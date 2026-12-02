/**
 * Matriz de handoff da Nina → responsáveis reais (team_members).
 *
 * Reutiliza a infraestrutura existente:
 *  - conversations.assigned_user_id / assigned_at / ai_paused / human_takeover_required
 *  - conversation_handoff_events
 *  - pipeline_stages "Encaminhado para humano" (nomes NÃO alterados)
 *  - public.pick_next_dermoconsultora() para distribuição das dermoconsultoras
 *
 * Nenhum UUID é hardcoded: cada destino é resolvido por e-mail do team_member
 * (ou pela função existente, no caso das dermoconsultoras).
 * A conta master paula@lakma.com.br NUNCA é destino operacional.
 */

import { resolveCarrier } from "./shopify.ts";

// deno-lint-ignore no-explicit-any
type Admin = any;

export type HandoffDestination = "comercial" | "parcerias" | "financeiro" | "dermoconsultant";

/** E-mails oficiais dos destinos (resolvidos em team_members). */
export const DESTINATION_EMAILS: Record<Exclude<HandoffDestination, "dermoconsultant">, string> = {
  comercial: "comerciallakma0@gmail.com", // Paula Rodrigues (NÃO é a conta master)
  parcerias: "carla@lakma.com.br", // Carla
  financeiro: "financeiro@lakma.com.br", // Leticia
};

/** Conta master — jamais pode ser destino operacional. */
export const MASTER_EMAIL_BLOCKLIST = ["paula@lakma.com.br"];

/**
 * ── MOTIVOS ESTRUTURADOS (fonte da verdade do roteamento) ───────────────────
 * O destino é resolvido pelo `handoff_reason` interno, NUNCA pelo texto que a
 * Nina escreve ao cliente. A mensagem pode mudar livremente sem afetar o roteio.
 */
export const REASON_DESTINATIONS = {
  // Paula Rodrigues (comercial / SAC / logística)
  stock: "comercial",
  exchange: "comercial",
  return: "comercial",
  damaged_product: "comercial",
  missing_item: "comercial",
  complaint_sac: "comercial",
  resale: "comercial",
  wholesale: "comercial",
  supplier: "comercial",
  product_missing_price: "comercial",
  site_error: "comercial",
  cart_error: "comercial",
  checkout_error: "comercial",
  distribution_handoff: "comercial",
  brand_representation: "comercial",
  // Casos escalados com devolução de valor / contestação (Paula Rodrigues)
  refund_request: "comercial",
  chargeback_dispute: "comercial",

  // Carla (cupom / parcerias / influenciadoras)
  coupon_issue: "parcerias",
  partnership: "parcerias",
  influencer: "parcerias",
  collab: "parcerias",
  content_creator: "parcerias",


  // Leticia (financeiro)
  payment: "financeiro",
  invoice: "financeiro",

  // ── Motivos canônicos NOVOS (Fase A) — financeiro detalhado ──────────────
  // Somente estes (ver EXPEDICAO_GRANT_REASONS) podem gerar concessão de
  // acesso da expedição ao Chat ao Vivo. `payment`/`invoice` legados NÃO.
  payment_unidentified: "financeiro",
  payment_pending: "financeiro",
  payment_declined: "financeiro",
  charge_issue: "financeiro",
  duplicate_charge: "financeiro",
  boleto_issue: "financeiro",
  pix_issue: "financeiro",
  card_issue: "financeiro",
  payment_receipt: "financeiro",
  invoice_request: "financeiro",
  
  order_financial_question: "financeiro",

  // ── Motivos canônicos NOVOS (Fase A) — rastreio / expedição ──────────────
  tracking_not_received: "financeiro",
  tracking_code_invalid: "financeiro",
  tracking_no_update: "financeiro",
  tracking_help: "financeiro",
  carrier_question: "financeiro",
  shipped_no_info: "financeiro",
  where_is_my_order: "financeiro",
  tracking_link_issue: "financeiro",

  // Dermoconsultora (técnico / sensível)
  technical_question: "dermoconsultant",
  sensitive_case: "dermoconsultant",
  contraindication: "dermoconsultant",
  reaction: "dermoconsultant",
  allergy: "dermoconsultant",
  pregnancy_breastfeeding: "dermoconsultant",
  sensitized_or_injured_skin: "dermoconsultant",
  medication_or_dermatological_treatment: "dermoconsultant",
  recent_procedure: "dermoconsultant",
  protocol_adaptation: "dermoconsultant",
  protocol_product_substitution: "dermoconsultant",
  missing_technical_information: "dermoconsultant",
  product_link_not_found_after_search: "dermoconsultant",

  // Pedido explícito de atendimento humano por dermoconsultora (não é caso sensível)
  dermoconsultora_request: "dermoconsultant",
} as const satisfies Record<string, HandoffDestination>;

export type HandoffReason = keyof typeof REASON_DESTINATIONS;

/**
 * Regras operacionais anexadas ao prompt em todos os caminhos de resposta.
 * Mantidas junto da matriz canônica para o agente e o fallback não divergirem.
 */
export const TRACKING_HANDOFF_PROMPT = `
<tracking_handoff>
Qualquer assunto pós-compra do cliente — o pedido dele, financeiro, entrega, frete, prazo, envio, postagem, despacho, transportadora, rastreio ou logística — deve ser encaminhado imediatamente para a Leticia, sem perguntar novamente se o cliente deseja o encaminhamento e sem exigir que ele especifique antes se é rastreio, atraso ou entrega. Frases como "quero saber do meu pedido", "dúvida sobre meu pedido", "meus produtos ainda não chegaram" ou "cadê meu pedido" já bastam. Intenção de compra ("quero fazer um pedido", "quero comprar", "quais produtos vocês têm") NÃO é pós-compra e continua com você. Use exatamente um motivo estruturado aprovado:
- pedido atrasado, não chegou, não recebido ou "onde está meu pedido" -> where_is_my_order
- rastreio parado ou sem atualização -> tracking_no_update
- código de rastreio não recebido -> tracking_not_received
- código de rastreio inválido -> tracking_code_invalid
- link de rastreio com erro -> tracking_link_issue
- pedido enviado/postado/despachado ou dúvida sobre postagem e despacho -> shipped_no_info
- dúvida sobre transportadora, Correios, Jadlog ou Sedex -> carrier_question
- dúvida genérica de rastreio -> tracking_help
- EXCEÇÃO (consulta simples, NÃO encaminhar): o cliente só envia o código de rastreio ou só pergunta como/onde rastrear ou acompanhar, sem relatar problema. Oriente a inserir o código diretamente no site da transportadora responsável pelo envio. Você NÃO tem acesso ao rastreio: nunca diga onde a encomenda está, cidade, previsão de entrega, nem que consultou, verificou ou vai consultar o código. Não cite o nome da transportadora se ele não estiver nesta conversa.
- prazo de entrega, "quando chega", "quantos dias", frete, endereço, alteração, dúvida genérica sobre o pedido/compra já realizada ou questão administrativa/pós-compra -> order_financial_question
- pagamento, cobrança, Pix, cartão, boleto ou nota fiscal do pedido -> use o motivo financeiro específico correspondente (Leticia)
- reembolso, estorno, cancelamento com devolução de valor ou contestação de cobrança -> refund_request / chargeback_dispute (Paula Rodrigues, NÃO Leticia)
- produto avariado, item faltando, troca, devolução ou reclamação/SAC -> Paula Rodrigues


Ao confirmar o encaminhamento, inclua no retorno interno [[HANDOFF:<motivo>]]. O marcador não é texto para o cliente.
Não classifique esses casos como sensitive_case e não os encaminhe para dermoconsultora.

Se a necessidade atual do cliente for logística ou o pedido dele (entrega, frete, prazo, envio, postagem, despacho, transportadora, rastreio, localização do pedido ou pedido não recebido), o encaminhamento é para a Leticia mesmo que a conversa tenha histórico dermatológico ou a mesma mensagem cite um problema de pele.

Casos de pele, lesão, sensibilidade, alergia, reação, gestação/lactação, medicamento, procedimento recente, contraindicação, protocolo ou orientação dermatológica seguem as regras da dermoconsultora quando NÃO houver assunto logístico ou pós-compra na necessidade atual.

Quando o cliente pedir explicitamente para falar com uma dermoconsultora, especialista em estética, especialista da pele ou alguém da equipe de dermoconsultoras, confirme o encaminhamento e inclua [[HANDOFF:dermoconsultora_request]]. Dúvidas sobre "qual protocolo usar", "escolher um protocolo" ou "me indique um protocolo", sem pedir uma pessoa, continuam sendo respondidas pela Nina com a base de conhecimento.

LINGUAGEM OBRIGATÓRIA: ao confirmar um encaminhamento pós-compra, fale sempre da Leticia ou do setor responsável pelo pedido. Exemplo: "Vou encaminhar seu atendimento para a Leticia, que vai verificar as informações do seu pedido." É PROIBIDO dizer "equipe de expedição", "setor de expedição", "time de expedição", "nossa expedição" ou qualquer variação com a palavra expedição — esse time não existe para o cliente.

ENCAMINHAMENTOS PARA PAULA RODRIGUES (comercial estratégico e casos escalados):
- quer ser distribuidor, revendedor, representante da marca ou parceria comercial como canal de venda -> [[HANDOFF:distribution_handoff]]
- reembolso, estorno, cancelamento com devolução de valor, contestação de cobrança/chargeback, troca, devolução, produto avariado, item faltando ou reclamação/SAC -> motivo correspondente (refund_request, chargeback_dispute, exchange, return, damaged_product, missing_item, complaint_sac)
Esses casos têm prioridade sobre o fluxo operacional da Leticia quando houver conflito.

ENCAMINHAMENTOS PARA CARLA (influenciadoras):
- influenciadora, criadora de conteúdo, collab, permuta, parceria de divulgação -> [[HANDOFF:influencer]]

LINGUAGEM: cite sempre "Paula Rodrigues" e "Carla" pelo nome real. É PROIBIDO dizer "setor de reembolso", "equipe de parcerias", "setor de influenciadores", "departamento comercial" ou qualquer setor fictício. Nunca use o nome "Ana Carla".
NÃO trate como distribuidor: "quero comprar", "quero fazer um pedido", "quanto custa", "comprar em quantidade", "desconto para profissional". NÃO trate como influenciadora: "gosto da marca", "posso postar o produto?", "posso marcar vocês no Instagram?", "tem desconto?".
</tracking_handoff>`;


/**
 * Allowlist FECHADA de motivos que concedem acesso da expedição ao Chat ao Vivo.
 * Espelha `public.is_expedicao_handoff_reason` no banco. Motivos legados
 * (`payment`, `invoice`) e qualquer outro NÃO concedem acesso.
 */
export const EXPEDICAO_GRANT_REASONS: ReadonlySet<string> = new Set([
  "payment_unidentified", "payment_pending", "payment_declined", "charge_issue",
  "duplicate_charge", "boleto_issue", "pix_issue", "card_issue", "payment_receipt",
  "invoice_request", "refund_request", "order_financial_question",
  "tracking_not_received", "tracking_code_invalid", "tracking_no_update",
  "tracking_help", "carrier_question", "shipped_no_info", "where_is_my_order",
  "tracking_link_issue",
]);

export function isExpedicaoGrantReason(reason: string | null | undefined): boolean {
  return !!reason && EXPEDICAO_GRANT_REASONS.has(String(reason).trim().toLowerCase());
}

/**
 * Remove marcadores `[[HANDOFF:...]]` de QUALQUER texto vindo do cliente.
 * Defesa contra injeção: o cliente nunca pode induzir um encaminhamento.
 */
export function stripHandoffMarkers(text: string | null | undefined): string {
  return String(text ?? "").replace(/\[\[\s*HANDOFF\s*:[^\]]*\]\]/gi, "").trim();
}

/** Motivos legados (pt-BR, vindos da regex antiga) -> motivo canônico. */
const REASON_ALIASES: Record<string, HandoffReason> = {
  estoque: "stock",
  troca: "exchange",
  devolucao: "return",
  produto_avariado: "damaged_product",
  produto_faltando: "missing_item",
  reclamacao_sac: "complaint_sac",
  revenda: "resale",
  atacado: "wholesale",
  fornecedor: "supplier",
  produto_sem_preco: "product_missing_price",
  erro_site: "site_error",
  erro_carrinho: "cart_error",
  erro_checkout: "checkout_error",
  problema_cupom: "coupon_issue",
  parceria: "partnership",
  influenciadora: "influencer",
  collab: "collab",
  criadora_conteudo: "content_creator",
  distribuidor: "distribution_handoff",
  distribuicao: "distribution_handoff",
  representacao: "brand_representation",
  reembolso: "refund_request",
  estorno: "refund_request",
  contestacao_cobranca: "chargeback_dispute",

  pagamento: "payment_unidentified",
  nota_fiscal: "invoice_request",
  gestante: "pregnancy_breastfeeding",
  lactante: "pregnancy_breastfeeding",
  alergia: "allergy",
  reacao: "reaction",
  pele_sensibilizada: "sensitized_or_injured_skin",
  contraindicacao: "contraindication",
  medicamento_dermatologico: "medication_or_dermatological_treatment",
  procedimento_recente: "recent_procedure",
  adaptacao_protocolo: "protocol_adaptation",
  duvida_tecnica: "technical_question",
  protocolo_nao_aprovado: "missing_technical_information",
  link_nao_localizado: "product_link_not_found_after_search",
  dermoconsultora: "dermoconsultora_request",
};

/** Normaliza qualquer motivo (canônico ou legado) -> { reason, destination }. */
export function resolveHandoffReason(
  raw: string | null | undefined,
): { reason: HandoffReason; destination: HandoffDestination } | null {
  if (!raw) return null;
  const key = String(raw).trim().toLowerCase().replace(/[\s-]+/g, "_");
  // Os dois nomes legados agora convergem para motivos aceitos pela trava
  // atômica da expedição. Isso evita um destino "financeiro" sem acesso da Leticia.
  const normalizedKey = key === "payment" ? "payment_unidentified" : key === "invoice" ? "invoice_request" : key;
  const canonical = (normalizedKey in REASON_DESTINATIONS ? normalizedKey : REASON_ALIASES[normalizedKey]) as HandoffReason | undefined;
  if (!canonical) return null;
  return { reason: canonical, destination: REASON_DESTINATIONS[canonical] };
}

/**
 * Extrai o marcador estruturado `[[HANDOFF:<reason>]]` do texto do agente.
 * Retorna o motivo resolvido e o texto SEM o marcador (para envio ao cliente).
 */
export function extractHandoffMarker(text: string): {
  target: { reason: HandoffReason; destination: HandoffDestination } | null;
  cleaned: string;
} {
  const RE = /\[\[HANDOFF:\s*([a-z0-9_\-\s]+?)\s*\]\]/gi;
  let found: string | null = null;
  const cleaned = text.replace(RE, (_m, r) => {
    if (!found) found = String(r);
    return "";
  });
  return { target: resolveHandoffReason(found), cleaned };
}


/**
 * ⚠️ LEGADO — fallback de último recurso.
 * Regex sobre texto natural. NÃO é mais o mecanismo principal de roteamento:
 * só é consultada quando nenhum `handoff_reason` estruturado foi informado.
 */
const SENSITIVE_REASON_MATRIX: Array<{ reason: string; destination: HandoffDestination; rx: RegExp }> = [
  { reason: "gestante", destination: "dermoconsultant", rx: /gestante|gr[áa]vida|gesta(?:ç|c)[ãa]o/i },
  { reason: "lactante", destination: "dermoconsultant", rx: /lactante|amament/i },
  { reason: "alergia", destination: "dermoconsultant", rx: /alergi/i },
  { reason: "pele_sensibilizada", destination: "dermoconsultant", rx: /sensibiliz|pele sens[íi]vel|lesionad/i },
  { reason: "contraindicacao", destination: "dermoconsultant", rx: /contraindic|contra-indic/i },
  { reason: "medicamento_dermatologico", destination: "dermoconsultant", rx: /medicament|roacutan|isotretino[íi]na|tratamento dermatol[óo]gico|dermatologista/i },
  { reason: "procedimento_recente", destination: "dermoconsultant", rx: /procedimento recente|f(?:ez|iz) (peeling|laser|microagulhamento)|p[óo]s[- ]procedimento/i },
  // Avaliada depois dos motivos clínicos mais específicos para não roubar
  // classificações como procedimento recente.
  {
    reason: "reacao",
    destination: "dermoconsultant",
    // Vocabulário técnico + descrição natural de reação adversa em curso.
    // A parte natural exige sintoma em ESTADO atual/recente E contexto de pele/
    // região do corpo ou de uso/aplicação de produto/procedimento. Palavras
    // isoladas (ácido, peeling, vermelha, ardendo, coçando, descamando) não bastam.
    rx: (() => {
      // Contexto obrigatório: parte do corpo OU uso/aplicação de produto/procedimento.
      const ctx =
        "\\b(?:pele|rosto|face|pesco[çc]o|colo|m[ãa]os?|bra[çc]os?|pernas?|corpo|regi[ãa]o|usei|usando|apliquei|aplicando|passei|passando|ap[óo]s|depois)\\b";
      // Sintoma em estado atual/recente (nunca a palavra solta).
      const core =
        "\\b(?:ficou|ficaram|fiquei|est[áa]|estou|t[áa]|continua|continuo|segue|amanheceu|amanheci|acordei)\\s+" +
        "(?:muito\\s+|bem\\s+|toda\\s+|todo\\s+|super\\s+|meio\\s+|bastante\\s+|um\\s+pouco\\s+)*" +
        "(?:vermelh[ao]s?|ardendo|ard[êe]ncia|queimando|queimou|irritad[ao]s?|irrita[çc][ãa]o|co[çc]ando|coceira|descamando|descama[çc][ãa]o|inchad[ao]s?|inchou|bolhas?|ferid[ao]s?|sensibilizad[ao]s?)\\b";
      return new RegExp(
        "rea[çc][ãa]o|reagiu|ard[êe]ncia forte|incha[çc]o" +
          `|${ctx}[\\s\\S]{0,60}${core}` +
          `|${core}[\\s\\S]{0,60}${ctx}`,
        "i",
      );
    })(),
  },
  { reason: "adaptacao_protocolo", destination: "dermoconsultant", rx: /adapta[çc][ãa]o.{0,15}protocolo|trocar.{0,10}produto.{0,10}protocolo/i },
  { reason: "duvida_tecnica", destination: "dermoconsultant", rx: /d[úu]vida t[ée]cnica|avalia[çc][ãa]o (t[ée]cnica|humana)|orienta[çc][ãa]o dermatol[óo]gica/i },
  { reason: "protocolo_nao_aprovado", destination: "dermoconsultant", rx: /protocolo n[ãa]o aprovado|protocolo n[ãa]o cadastr/i },
  { reason: "link_nao_localizado", destination: "dermoconsultant", rx: /link n[ãa]o (encontrad|localizad)|n[ãa]o (consegui|localizei) (o )?link|n[ãa]o encontrei o link/i },
  // Pedido explícito de falar com uma dermoconsultora/pessoa dermatológica.
  // Exige intenção de contato humano + alvo dermatológico/estético próximo no texto.
  // Termos genéricos como "alguém da equipe", "atendente humano" ou "especialista"
  // isolados NÃO disparam este motivo.
  {
    reason: "dermoconsultora_request",
    destination: "dermoconsultant",
    rx: /(?=[\s\S]{0,120}(?:\bdermoconsultora\b|\bdermo\s+consultora\b|\bdermo\b|\bespecialista\s+em\s+est[ée]tica\b|\bespecialista\s+da\s+pele\b|\bespecialista\s+em\s+protocolo\b|\balgu[ée]m\s+da\s+equipe\s+de\s+dermoconsultoras\b))(?=[\s\S]{0,120}(?:\b(?:quero|preciso|gostaria|poderia|desejo|quer|pode)\b[\s\S]{0,40})?\b(?:falar|conversar|atendimento|atender|passar|passa|transferir|transfere|chamar|ajudar|ajude|ajudaria|me\s+ajude|me\s+ajudaria)\b)/i,
  },
];

/**
 * ── CASOS ESCALADOS + DISTRIBUIÇÃO + INFLUENCIADORAS — PRECEDÊNCIA ABSOLUTA ──
 * Avaliada ANTES da logística e da matriz dermatológica.
 * comercial  -> Paula Rodrigues   |   parcerias -> Carla
 */
const PRIORITY_REASON_MATRIX: Array<{ reason: string; destination: HandoffDestination; rx: RegExp }> = [
  // Reembolso / estorno / cancelamento com devolução de valor -> Paula
  {
    reason: "refund_request",
    destination: "comercial",
    rx: /\breembols\w*|\bestorn\w*|\bressarci\w*|\brestitui[çc][ãa]o\b|dinheiro de volta|(?:devolver|devolu[çc][ãa]o|receber|quero|queria)\s+(?:o\s+|meu\s+|do\s+)?(?:dinheiro|valor pago|valor da compra)/i,
  },
  // Contestação de cobrança / chargeback -> Paula
  {
    reason: "chargeback_dispute",
    destination: "comercial",
    rx: /\bchargeback\b|contest(?:ar|a[çc][ãa]o|ando)\s+(?:essa\s+|esta\s+|a\s+|uma\s+)?(?:cobran[çc]a|compra|pagamento|transa[çc][ãa]o)|disputa\s+de\s+cobran[çc]a/i,
  },
  // Produto avariado / item faltando / troca / devolução / SAC -> Paula
  { reason: "produto_avariado", destination: "comercial", rx: /avariad|danificad|quebrad|vazand|amassad|chegou\s+(?:todo\s+)?(?:estragad|derramad)/i },
  { reason: "produto_faltando", destination: "comercial", rx: /faltando|faltou|veio incompleto|item a menos|n[ãa]o veio\s+(?:o\s+|um\s+)?(?:produto|item)/i },
  { reason: "troca", destination: "comercial", rx: /\btroca(?:r)?\b/i },
  { reason: "devolucao", destination: "comercial", rx: /devolu[çc][ãa]o|devolver\s+(?:o\s+|os\s+)?(?:produto|produtos|pedido|item)/i },
  { reason: "reclamacao_sac", destination: "comercial", rx: /reclama[çc][ãa]o|\bsac\b|procon/i },

  // Distribuição / revenda / representação / parceria comercial de canal -> Paula
  {
    reason: "distribuidor",
    destination: "comercial",
    rx: /\bdistribuidor(?:a|es|as)?\b|\bdistribui[çc][ãa]o\b|\bdistribuir\s+(?:a\s+|os\s+|as\s+)?(?:marca|produtos?)\b|\brevend\w*|\batacadista\b|\batacado\b/i,
  },
  {
    reason: "representacao",
    destination: "comercial",
    rx: /\brepresentante\b|\brepresenta[çc][ãa]o\b|representar\s+(?:a\s+)?(?:marca|lakma)|parceria comercial|canal de vendas?|\bfornecedor\b/i,
  },

  // Influenciadora / criadora de conteúdo / collab / divulgação -> Carla
  {
    reason: "influenciadora",
    destination: "parcerias",
    rx: /\binfluenciador(?:a|es|as)?\b|\binfluencer\b|\bugc\b|criador(?:a|es|as)?\s+de\s+conte[úu]do|\bcollab\b|\bpermuta\b|parceria\s+(?:de\s+)?(?:divulga[çc][ãa]o|conte[úu]do|com\s+influenciador\w*)|divulga[çc][ãa]o\s+(?:da\s+marca|dos\s+produtos)|criar\s+conte[úu]do\s+(?:para|pra|com)\s+(?:a\s+)?(?:marca|voc[êe]s|lakma)/i,
  },
];

/**
 * Frases de intenção de compra que NÃO podem ser lidas como distribuição
 * nem como parceria de conteúdo.
 */
const COMMERCIAL_FALSE_POSITIVE_RX =
  /^(?:[^.?!]{0,120})?(?:quero comprar|gostaria de comprar|quero fazer um pedido|quanto custa|qual o pre[çc]o|voc[êe]s vendem para profissional|comprar em (?:maior )?quantidade|desconto para profissional|posso (?:postar|marcar) (?:o produto|voc[êe]s)|gosto da marca|tem desconto)/i;


/**
 * ── LOGÍSTICA PÓS-COMPRA (Leticia) — PRECEDÊNCIA MÁXIMA ─────────────────────
 * Avaliada ANTES da matriz dermatológica: entrega, frete, prazo, envio,
 * postagem, despacho, transportadora, rastreio, localização do pedido ou
 * pedido não recebido pertencem à expedição, mesmo com histórico dermatológico.
 */
const LOGISTICS_REASON_MATRIX: Array<{ reason: string; destination: HandoffDestination; rx: RegExp }> = [
  { reason: "tracking_no_update", destination: "financeiro", rx: /rastre(?:io|amento).{0,35}(n[ãa]o atualiza|sem atualiza[çc][ãa]o|parad[oa]|n[ãa]o muda)/i },
  { reason: "tracking_not_received", destination: "financeiro", rx: /(n[ãa]o recebi|sem).{0,25}c[óo]digo.{0,15}(de )?rastreio|c[óo]digo.{0,15}(de )?rastreio.{0,25}n[ãa]o (chegou|recebi)/i },
  { reason: "tracking_code_invalid", destination: "financeiro", rx: /c[óo]digo.{0,15}(de )?rastreio.{0,30}(inv[áa]lid|n[ãa]o funciona|erro)/i },
  { reason: "tracking_link_issue", destination: "financeiro", rx: /link.{0,20}(de )?rastreio.{0,30}(n[ãa]o abre|n[ãa]o funciona|erro)|rastreio.{0,20}link.{0,20}(inv[áa]lid|quebrad|erro)/i },
  { reason: "carrier_question", destination: "financeiro", rx: /transportadora|correios|jadlog|\bsedex\b/i },
  { reason: "where_is_my_order", destination: "financeiro", rx: /onde (est[áa]|t[áa]).{0,20}(meu |minha )?(pedido|encomenda)|(pedido|entrega|encomenda).{0,35}(atrasad|n[ãa]o chegou|n[ãa]o foi entregue|n[ãa]o recebi)|atraso.{0,20}(pedido|entrega)|ainda n[ãa]o (chegou|chegaram|recebi|recebemos)|n[ãa]o (chegou|chegaram) at[ée] agora|n[ãa]o recebi.{0,20}(meu |minha )?(pedido|encomenda|compra)|acompanhar.{0,20}(meu|meus|minha|minhas)?\s*(pedido|pedidos|encomenda|entrega)|(cad[êe]|onde (est[áa]|t[áa]|anda|andam))\s+(o |a |os |as )?(meu|minha|meus|minhas)?\s*(pedido|pedidos|encomenda|compra|produto|produtos|itens|mercadoria)|(pedido|pedidos|produto|produtos|encomenda|compra|itens|mercadoria)[^.?!]{0,45}(ainda n[ãa]o|n[ãa]o)\s*(chegou|chegaram|foi entregue|foram entregues|recebi)|(estou|est[ou]|t[ôo])\s+esperando[^.?!]{0,30}(pedido|produto|produtos|encomenda|compra|entrega|chegar)|(pedido|pedidos|entrega|produto|produtos|encomenda|compra)[^.?!]{0,35}(demorando|atrasando|atrasad)|quando[^.?!]{0,30}(chega|chegam|chegar[áa]|chegar[ãa]o|vou receber|recebo)|\bn[ãa]o\s+(?:me\s+)?entregaram\b/i },
  { reason: "shipped_no_info", destination: "financeiro", rx: /(pedido|compra).{0,25}(enviad|despachad).{0,35}(sem informa[çc][ãa]o|sem rastreio|n[ãa]o recebi)|n[ãa]o recebi.{0,25}(informa[çc][ãa]o|rastreio).{0,25}(pedido|compra)|\b(?:foi|foram|j[áa])\s+(?:foi\s+)?(?:enviad|postad|despachad|expedid)|\b(?:postou|postaram|enviaram|despacharam|expediram)\b|saiu p(?:ara|ra) entrega|\bpostagem\b|\bdespacho\b/i },
  // "código não funciona / inválido / não encontrado" sem a palavra rastreio
  // (nunca quando o assunto é cupom/desconto).
  { reason: "tracking_code_invalid", destination: "financeiro", rx: /^(?![\s\S]*(?:cupom|desconto|promo))[\s\S]*(?:c[óo]digo[^.?!\n]{0,30}(?:n[ãa]o (?:funciona|existe|aparece|consta|[ée] encontrado|foi encontrado|foi localizado)|inv[áa]lid|d[áa] erro)|rastre(?:io|amento)[^.?!\n]{0,25}n[ãa]o (?:foi |[ée] )?(?:encontrad|localizad)|erro[^.?!\n]{0,15}rastre(?:io|amento))/i },
  // Código de rastreio no formato Correios (ex.: AP123456789BR), sozinho ou
  // dentro da frase. Só o formato exato: 2 letras + 9 dígitos + 2 letras.
  { reason: "tracking_help", destination: "financeiro", rx: /\brastre(?:io|ar|ando|amento)\b|(?:^|[^a-z0-9])[a-z]{2}\d{9}[a-z]{2}(?![a-z0-9])/i },
  { reason: "order_financial_question", destination: "financeiro", rx: /(?:prazo|previs[ãa]o).{0,25}(?:entrega|pedido|chegar|chegada)|\bprazo de entrega\b|\bfrete\b|(?:endere[çc]o).{0,35}(?:pedido|entrega|compra)|(?:alterar|altera[çc][ãa]o|confirmar).{0,35}(?:endere[çc]o|pedido|entrega)|quando (?:chega|vai chegar|chegar[áa]|sai|ser[áa] entregue)|quanto tempo.{0,25}(?:demora|chega|entrega|chegar)|chegar(?:ia|[áa])?\s+em\s+\S+\s+dias?|quantos dias|(?:problema|d[úu]vida|ajuda).{0,30}(?:pedido|compra|entrega)|(?:pedido|compra).{0,35}(?:problema|d[úu]vida|ajuda|endere[çc]o|frete|administrativ|p[óo]s[- ]compra|informa[çc][ãa]o|confirma[çc][ãa]o)|(?:sobre|do|da|de|no|na|com)\s+(?:o\s+|a\s+|os\s+|as\s+)?(?:meu|minha|meus|minhas)\s+(?:pedido|pedidos|compra|compras|encomenda|produto|produtos|itens)|(?:meu|minha|meus|minhas)\s+(?:pedido|pedidos|compra|encomenda)\b|\b(?:entrega|entregue|expedi[çc][ãa]o|log[íi]stica)\b/i },
];

const REASON_MATRIX: Array<{ reason: string; destination: HandoffDestination; rx: RegExp }> = [
  // ── Leticia (rastreio / expedição / logística) ───────────────────────────
  ...LOGISTICS_REASON_MATRIX,


  // ── Leticia (financeiro detalhado) ───────────────────────────────────────
  { reason: "duplicate_charge", destination: "financeiro", rx: /cobran[çc]a.{0,20}(duplicad|duas vezes)|cobrou.{0,15}duas vezes/i },
  { reason: "payment_declined", destination: "financeiro", rx: /pagamento.{0,25}(recusad|negad|n[ãa]o aprov)|cart[ãa]o.{0,25}(recusad|negad)/i },
  { reason: "payment_pending", destination: "financeiro", rx: /pagamento.{0,25}(pendent|processando|aguardando)|pedido.{0,25}aguardando pagamento/i },
  { reason: "payment_receipt", destination: "financeiro", rx: /comprovante.{0,20}(pagamento|pix)|enviar comprovante/i },
  { reason: "boleto_issue", destination: "financeiro", rx: /boleto/i },
  { reason: "pix_issue", destination: "financeiro", rx: /\bpix\b/i },
  { reason: "card_issue", destination: "financeiro", rx: /cart[ãa]o.{0,30}(erro|problema|n[ãa]o passa|falh)/i },
  { reason: "invoice_request", destination: "financeiro", rx: /nota fiscal|\bnfe?\b|danfe/i },
  { reason: "refund_request", destination: "comercial", rx: /reembolso|estorno/i },
  { reason: "charge_issue", destination: "financeiro", rx: /cobran[çc]a|valor cobrado/i },
  { reason: "payment_unidentified", destination: "financeiro", rx: /pagamento|pagar/i },

  // ── Paula Rodrigues (comercial / SAC / logística) ────────────────────────
  { reason: "estoque", destination: "comercial", rx: /\bestoque\b|sem estoque|indispon[íi]vel/i },
  { reason: "troca", destination: "comercial", rx: /\btroca(r)?\b/i },
  { reason: "devolucao", destination: "comercial", rx: /devolu[çc][ãa]o|devolver/i },
  { reason: "produto_avariado", destination: "comercial", rx: /avariad|danificad|quebrad|vazand/i },
  { reason: "produto_faltando", destination: "comercial", rx: /faltando|veio incompleto|n[ãa]o veio/i },
  { reason: "reclamacao_sac", destination: "comercial", rx: /reclama[çc][ãa]o|\bsac\b|procon/i },
  { reason: "revenda", destination: "comercial", rx: /revend/i },
  { reason: "atacado", destination: "comercial", rx: /atacado/i },
  { reason: "fornecedor", destination: "comercial", rx: /fornecedor/i },
  { reason: "produto_sem_preco", destination: "comercial", rx: /sem pre[çc]o|pre[çc]o n[ãa]o (aparece|consta)/i },
  { reason: "erro_site", destination: "comercial", rx: /erro no site|site fora|site n[ãa]o (abre|carrega)/i },
  { reason: "erro_carrinho", destination: "comercial", rx: /carrinho/i },
  { reason: "erro_checkout", destination: "comercial", rx: /checkout|finalizar (a )?compra n[ãa]o/i },

  // ── Carla (parcerias / influenciadoras) ──────────────────────────────────
  // Cupom só é assunto da Carla com contexto explícito de influenciadora/parceria.
  // "Meu cupom de desconto não funciona" NÃO é encaminhado aqui.
  { reason: "problema_cupom", destination: "parcerias", rx: /(?=.*(?:influenciador\w*|influencer|criador\w*\s+de\s+conte[úu]do|\bcollab\b|\bugc\b|permuta|parceria))(?=.*cupom).*/i },
  { reason: "parceria", destination: "parcerias", rx: /parceria/i },
  { reason: "influenciadora", destination: "parcerias", rx: /influencia(dora)?|influencer/i },
  { reason: "collab", destination: "parcerias", rx: /collab/i },

];

/** Termos fortes de distribuição/influência: anulam o filtro de falso positivo. */
const STRONG_COMMERCIAL_INTENT_RX =
  /\bdistribuidor\w*|\bdistribui[çc][ãa]o\b|\brevend\w*|\brepresentante\b|\brepresenta[çc][ãa]o\b|parceria comercial|canal de vendas?|\binfluenciador\w*|\binfluencer\b|criador\w*\s+de\s+conte[úu]do|\bcollab\b|\bpermuta\b|\batacado\b|\batacadista\b/i;

/** Frase puramente de compra, sem intenção real de distribuição/parceria. */
export function isCommercialFalsePositive(text: string): boolean {
  return COMMERCIAL_FALSE_POSITIVE_RX.test(text) && !STRONG_COMMERCIAL_INTENT_RX.test(text);
}

/**
 * ⚠️ LEGADO — fallback. Detecta motivo a partir do texto natural e o converte
 * para o motivo canônico estruturado. Retorna null se nada casar.
 */
export function detectHandoffTarget(
  text: string,
): { reason: HandoffReason; destination: HandoffDestination } | null {
  // Consulta simples de rastreio (só o código, ou "como/onde rastreio") não é
  // problema logístico: a Nina orienta e NÃO encaminha. Como esta função também
  // alimenta a herança de contexto, um "obrigada" depois do código não herda nada.
  if (detectSimpleTrackingLookup(text)) return null;
  return detectHandoffTargetRaw(text);
}

/** Classificação completa, sem a exceção da consulta simples de rastreio. */
function detectHandoffTargetRaw(
  text: string,
): { reason: HandoffReason; destination: HandoffDestination } | null {
  // Casos escalados (reembolso, estorno, contestação, avaria, item faltando,
  // troca, devolução, SAC), distribuição/representação e influenciadoras têm
  // precedência sobre a logística: são atendidos por Paula Rodrigues e Carla.
  if (!isCommercialFalsePositive(text)) {
    for (const entry of PRIORITY_REASON_MATRIX) {
      if (entry.rx.test(text)) return resolveHandoffReason(entry.reason);
    }
  }
  // Logística pós-compra tem precedência sobre o clínico: a necessidade atual de
  // entrega/frete/prazo/envio/rastreio pertence à expedição.
  for (const entry of LOGISTICS_REASON_MATRIX) {
    if (entry.rx.test(text)) return resolveHandoffReason(entry.reason);
  }
  // Sem assunto logístico, a classificação sensível permanece exatamente como era.
  for (const entry of SENSITIVE_REASON_MATRIX) {
    if (entry.rx.test(text)) return resolveHandoffReason(entry.reason);
  }
  for (const entry of REASON_MATRIX) {
    if (entry.rx.test(text)) return resolveHandoffReason(entry.reason);
  }
  return null;
}

// ── CONSULTA SIMPLES DE RASTREIO (sem encaminhamento) ───────────────────────

/** Mesmo formato já reconhecido pela matriz: 2 letras + 9 dígitos + 2 letras. */
const TRACKING_CODE_RX = /(?:^|[^a-z0-9])([a-z]{2}\d{9}[a-z]{2})(?![a-z0-9])/i;

export function extractTrackingCode(text: string | null | undefined): string | null {
  const m = TRACKING_CODE_RX.exec(String(text ?? ""));
  return m ? m[1].toUpperCase() : null;
}

/**
 * Sinais de problema logístico. Qualquer um deles mantém o encaminhamento para
 * a Leticia, mesmo que a mensagem traga um código de rastreio. Na dúvida
 * (prazo, previsão, "quando chega", endereço, cancelamento) também não é
 * consulta simples.
 */
const LOGISTICS_PROBLEM_RX = new RegExp(
  [
    String.raw`atras`,
    String.raw`demor`,
    String.raw`sem\s+atualiza`,
    String.raw`\bparad[oa]`,
    String.raw`\bn[ãa]o\s+(?:me\s+)?(?:atualiz|chegou|chegaram|chega\b|recebi|recebemos|entregaram|entregou|foi\s+entregue|veio|muda|mudou|sai\b|saiu|anda\b|andou|aparece|consta|encontr|localiz|funciona|abre|existe|consigo|consegui|d[áa]\b|acho|achei)`,
    String.raw`\bainda\s+n[ãa]o\b`,
    String.raw`\bnunca\b`,
    String.raw`at[ée]\s+agora`,
    String.raw`\bentregue\b`,
    String.raw`\bvoltou\b|\bvoltando\b|\bretorn`,
    String.raw`devolv|devolu`,
    String.raw`extravi|\bperd(?:eu|ido|ida|eram)\b|\bsumiu\b`,
    String.raw`endere[çc]o`,
    String.raw`inv[áa]lid|incorret|\berrad[oa]`,
    String.raw`\berro\b`,
    String.raw`problema`,
    String.raw`falar\s+com|\batendente\b|\bhumano\b|\balgu[ée]m\b|\bpessoa\b`,
    String.raw`urgen`,
    String.raw`\bh[áa]\s+(?:\d+|um|uma|dois|duas|tr[êe]s|v[áa]ri[oa]s|muit[oa]s|alguns|algumas)\b`,
    String.raw`\bfaz\s+(?:\d+|um|uma|dois|duas|tr[êe]s|v[áa]ri[oa]s|muit[oa]s|alguns|algumas|tempo)\b`,
    String.raw`\bdias\b|\bsemanas?\b`,
    String.raw`\bprazo\b|previs[ãa]o|\bquando\b`,
    String.raw`cancel`,
  ].join("|"),
  "i",
);

export function hasLogisticsProblemSignal(text: string | null | undefined): boolean {
  return LOGISTICS_PROBLEM_RX.test(String(text ?? ""));
}

/** Pergunta de "como / onde rastreio / acompanho", sem relato de problema. */
const TRACKING_HOWTO_RX = new RegExp(
  String.raw`\b(?:como|onde|aonde|por\s+onde|em\s+que\s+site|qual\s+(?:[ée]\s+)?(?:o\s+)?(?:site|link))\b[^.?!\n]{0,40}\b(?:rastre(?:io|ar|o|amento)|acompanh(?:o|ar)|consult(?:o|ar))\b` +
    String.raw`|\b(?:como|onde|aonde)\b[^.?!\n]{0,25}\b(?:vejo|ver|olho|olhar)\b[^.?!\n]{0,25}\b(?:c[óo]digo|rastreio|rastreamento)\b` +
    String.raw`|\b(?:consegue|conseguem|pode|podem)\b[^.?!\n]{0,25}\b(?:rastrear|ver|consultar|olhar)\b[^.?!\n]{0,30}\b(?:rastreio|rastreamento|c[óo]digo)\b` +
    String.raw`|\b(?:consegue|conseguem|pode|podem)\b[^.?!\n]{0,20}\brastrear\b`,
  "i",
);

/** Motivos logísticos que uma consulta simples pode substituir. */
const SIMPLE_LOOKUP_WITH_CODE: ReadonlySet<string> = new Set(["tracking_help", "where_is_my_order", "carrier_question"]);
const SIMPLE_LOOKUP_HOWTO: ReadonlySet<string> = new Set([
  "tracking_help", "where_is_my_order", "carrier_question", "order_financial_question",
]);

/**
 * Consulta simples de rastreio: o cliente só manda o código, ou só pergunta
 * como/onde rastrear ou acompanhar, SEM nenhum sinal de problema e sem assunto
 * de outro responsável (Paula, Carla, dermoconsultora, financeiro).
 * Retorna o código (ou null quando a pergunta é genérica) ou null se não for.
 */
export function detectSimpleTrackingLookup(
  text: string | null | undefined,
): { code: string | null } | null {
  const clean = stripHandoffMarkers(text);
  if (!clean) return null;
  const code = extractTrackingCode(clean);
  const howTo = TRACKING_HOWTO_RX.test(clean);
  if (!code && !howTo) return null;
  if (hasLogisticsProblemSignal(clean)) return null;
  const raw = detectHandoffTargetRaw(clean);
  if (raw) {
    const allowed = howTo ? SIMPLE_LOOKUP_HOWTO : SIMPLE_LOOKUP_WITH_CODE;
    if (!allowed.has(raw.reason)) return null;
  } else if (!code) {
    // Pergunta sem código e sem nenhum assunto de pedido/rastreio reconhecido.
    return null;
  }
  return { code };
}

export type ReliableCarrier = "correios" | "jadlog";

/**
 * Transportadora confiável a partir do que está gravado no registro de envio.
 * Passa só o nome gravado (sem código nem link) por `resolveCarrier`, então o
 * formato do código nunca decide. Frenet/Other/Outra/vazio -> null.
 */
export function reliableCarrierFromRecord(recordCarrier: string | null | undefined): ReliableCarrier | null {
  const resolved = resolveCarrier(null, null, recordCarrier ?? null);
  return resolved === "correios" || resolved === "jadlog" ? resolved : null;
}

/**
 * Procura o código do cliente nos registros de envio (`tracking_send_locks`,
 * chave normalizada). Não encontrado, transportadora não confiável ou falha na
 * consulta -> null (resposta genérica). Nunca lança erro.
 */
export async function resolveTrackingCarrier(
  supabase: Admin,
  code: string | null | undefined,
): Promise<ReliableCarrier | null> {
  const key = String(code ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!key) return null;
  try {
    const { data, error } = await supabase
      .from("tracking_send_locks")
      .select("carrier")
      .eq("tracking_key", key)
      .maybeSingle();
    if (error || !data) return null;
    return reliableCarrierFromRecord(data.carrier);
  } catch (_err) {
    return null;
  }
}

/** Resposta FIXA da consulta simples. Nunca traz status, cidade ou previsão. */
export function trackingLookupReply(opts: { hasCode: boolean; carrier?: ReliableCarrier | null }): string {
  if (!opts.hasCode) {
    return "Para acompanhar a atualização da entrega, utilize o seu código de rastreio diretamente no site da transportadora responsável pelo envio.";
  }
  const site = opts.carrier === "correios"
    ? "no site dos Correios"
    : opts.carrier === "jadlog"
    ? "no site da Jadlog"
    : "no site da transportadora responsável pelo envio";
  return `Esse é o seu código de rastreio. Para acompanhar a atualização da entrega, é só inserir esse código diretamente ${site}.`;
}

/** Motivos com encaminhamento determinístico para Paula Rodrigues / Carla. */
const DETERMINISTIC_PRIORITY_REASONS: ReadonlySet<string> = new Set(
  PRIORITY_REASON_MATRIX.map((entry) => resolveHandoffReason(entry.reason)?.reason).filter(Boolean) as string[],
);

export function isDeterministicPriorityReason(reason?: string | null): boolean {
  return DETERMINISTIC_PRIORITY_REASONS.has(String(reason ?? "").toLowerCase());
}


export type HandoffHistoryMessage = { from_type?: string; role?: string; content?: string | null };

/**
 * Classifica o turno atual e, apenas para respostas curtas/continuações, recupera
 * a intenção das mensagens recentes do cliente. Textos do agente nunca concedem
 * autoridade; servem somente para delimitar o contexto da conversa.
 */
export function detectHandoffTargetFromHistory(
  currentText: string,
  history: HandoffHistoryMessage[] = [],
): { reason: HandoffReason; destination: HandoffDestination } | null {
  const cleanCurrent = stripHandoffMarkers(currentText);
  const direct = detectHandoffTarget(cleanCurrent);
  if (direct) return direct;

  const isShortConfirmation = /^(?:sim|isso|isso mesmo|pode|por favor|dificuldade|n[ãa]o consigo|n[ãa]o funciona|obrigad[oa]?|obg|bom dia|boa tarde|boa noite)[.!?\s]*$/iu.test(cleanCurrent);
  const looksLikeAddress = cleanCurrent.length <= 100 && /\b(?:rua|r\.|avenida|av\.?|alameda|travessa|rodovia|estrada|pra[çc]a)\b.{1,80}\d+/iu.test(cleanCurrent);
  const isContinuation = isShortConfirmation || looksLikeAddress;
  if (!isContinuation) return null;

  const priorUserTexts = history
    .filter((entry) => (entry.from_type ?? entry.role) === "user")
    .map((entry) => stripHandoffMarkers(entry.content))
    .filter(Boolean)
    .filter((text) => text !== cleanCurrent)
    .slice(-3)
    .reverse();

  for (const priorText of priorUserTexts) {
    const target = detectHandoffTarget(priorText);
    if (target) return target;
  }
  return null;
}

export type HandoffTarget = { reason: HandoffReason; destination: HandoffDestination };

/**
 * Espelha public.is_sensitive_dermo_reason: casos clínicos sensíveis que têm
 * prioridade da dermoconsultora sênior. Mantido em sincronia com o SQL.
 */
const SENSITIVE_DERMO_REASONS = new Set([
  "sensitive_case",
  "pregnancy_breastfeeding",
  "allergy",
  "reaction",
  "sensitized_or_injured_skin",
  "contraindication",
  "medication_or_dermatological_treatment",
  "recent_procedure",
]);

export function isSensitiveDermoReason(reason?: string | null): boolean {
  return SENSITIVE_DERMO_REASONS.has(String(reason ?? "").toLowerCase());
}

export function resolveHandoffDecision(params: {
  structuredReason?: string | null;
  agentContent?: string | null;
  currentUserText: string;
  history?: HandoffHistoryMessage[];
}): { target: HandoffTarget | null; cleanedAgentContent: string; source: "structured" | "customer_intent" | "context" | "agent_promise" } {
  const marker = extractHandoffMarker(params.agentContent ?? "");
  const structured = resolveHandoffReason(params.structuredReason) ?? marker.target;
  if (structured) return { target: structured, cleanedAgentContent: marker.cleaned, source: "structured" };
  const direct = detectHandoffTarget(stripHandoffMarkers(params.currentUserText));
  // Determinístico: logística/financeiro (Leticia), casos escalados e
  // distribuição (Paula Rodrigues), influenciadoras (Carla), pedido explícito de
  // dermoconsultora e casos clinicamente sensíveis não dependem da frase que o
  // modelo escolheu escrever.
  const deterministic =
    direct?.destination === "financeiro" ||
    isDeterministicPriorityReason(direct?.reason) ||
    direct?.reason === "dermoconsultora_request" ||
    isSensitiveDermoReason(direct?.reason);
  if (deterministic || (direct && isConfirmedHandoffResponse(params.agentContent ?? ""))) {
    return { target: direct, cleanedAgentContent: marker.cleaned, source: "customer_intent" };
  }
  const contextual = detectHandoffTargetFromHistory(params.currentUserText, params.history ?? []);
  const eligibleContext =
    contextual?.destination === "financeiro" || isDeterministicPriorityReason(contextual?.reason) ? contextual : null;
  if (eligibleContext) return { target: eligibleContext, cleanedAgentContent: marker.cleaned, source: "context" };
  // Dermoconsultora: (1) a cliente confirmou ("sim", "pode", "quero"...) a
  // pergunta IMEDIATAMENTE anterior da Nina oferecendo encaminhar para a
  // dermoconsultora; (2) a resposta que a Nina vai enviar promete a
  // dermoconsultora. Nos dois casos o encaminhamento é aplicado antes do envio.
  if (!direct && isDermoOfferConfirmed(params.history ?? [], params.currentUserText)) {
    return { target: dermoTargetFromHistory(params.history ?? []), cleanedAgentContent: marker.cleaned, source: "context" };
  }
  if (!direct && isDermoPromise(marker.cleaned)) {
    return { target: dermoTargetFromHistory(params.history ?? []), cleanedAgentContent: marker.cleaned, source: "agent_promise" };
  }
  // Rede de segurança: nenhuma regra decidiu, mas a Nina afirmou ao cliente que
  // vai encaminhar para a Leticia. Só entra quando NÃO há outro destino detectado
  // na mensagem atual (Paula/Carla/dermo continuam com precedência).
  if (!direct && isLeticiaPromise(marker.cleaned)) {
    return { target: leticiaTargetFromHistory(params.history ?? []), cleanedAgentContent: marker.cleaned, source: "agent_promise" };
  }
  return { target: null, cleanedAgentContent: marker.cleaned, source: "customer_intent" };
}

const DERMO_ALVO = String.raw`(?:dermo\s*consultoras?|dermoconsultoras?|especialistas?)`;

/** Pergunta da Nina oferecendo encaminhar/passar/conectar/chamar a dermoconsultora. */
export function isDermoOfferQuestion(text: string | null | undefined): boolean {
  if (!text) return false;
  const sentences = String(text).match(/[^.!?\n]+[.!?]*/g) ?? [];
  const rx = new RegExp(
    String.raw`\b(?:posso|podemos|quer\s+que\s+eu|deseja\s+que\s+eu|gostaria\s+que\s+eu|prefere\s+que\s+eu)\b[^.!?]{0,40}\b(?:encaminh\w*|pass\w*|conect\w*|cham\w*|transfer\w*|direcion\w*)\b[^.!?]{0,60}\b` +
      DERMO_ALVO +
      String.raw`|\b(?:posso|podemos)\s+(?:te\s+|lhe\s+|o\s+|a\s+)?(?:encaminhar|passar|conectar|chamar|transferir|direcionar)\b[^.!?]{0,30}\b(?:para|pra|com)\s+(?:ela|a\s+especialista)\b`,
    "i",
  );
  return sentences.some((s) => s.trim().endsWith("?") && rx.test(s));
}

const AFFIRMATIVE_LINE = /^(?:sim|pode|pode\s+sim|quero|quero\s+sim|por\s+favor|sim[,\s]+por\s+favor|pode[,\s]+por\s+favor|claro|aceito)[.!\s]*$/iu;
const POLITE_LINE = /^(?:obrigad[oa]|obg|agrade[çc]o|ok|t[áa]|t[áa]\s+bom|bom\s+dia|boa\s+tarde|boa\s+noite)[.!\s]*$/iu;

/** Resposta curta afirmativa (linhas agrupadas: ao menos uma afirmativa, as demais só cortesia). */
export function isShortAffirmative(text: string | null | undefined): boolean {
  const lines = stripHandoffMarkers(text).split(/\n+/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length || lines.length > 4) return false;
  return lines.some((l) => AFFIRMATIVE_LINE.test(l)) && lines.every((l) => AFFIRMATIVE_LINE.test(l) || POLITE_LINE.test(l));
}

/**
 * A mensagem atual é uma confirmação curta E a última mensagem que não é da
 * cliente (imediatamente antes das mensagens dela) é a pergunta da Nina
 * oferecendo a dermoconsultora. Qualquer outra mensagem da cliente no meio que
 * não seja confirmação/cortesia invalida o contexto.
 */
export function isDermoOfferConfirmed(history: HandoffHistoryMessage[], currentUserText: string): boolean {
  if (!isShortAffirmative(currentUserText)) return false;
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    const who = entry.from_type ?? entry.role;
    if (who === "user") {
      const t = stripHandoffMarkers(entry.content);
      if (t && !isShortAffirmative(t) && !POLITE_LINE.test(t)) return false;
      continue;
    }
    return (who === "nina" || who === "assistant") && isDermoOfferQuestion(entry.content);
  }
  return false;
}

/** Promessa INEQUÍVOCA da Nina de que a dermoconsultora vai assumir/foi acionada. */
export function isDermoPromise(text: string | null | undefined): boolean {
  if (!text) return false;
  const sentences = String(text).match(/[^.!?\n]+[.!?]*/g) ?? [];
  const positive = new RegExp(
    String.raw`\b(?:vou|irei|vamos)\s+(?:te\s+|lhe\s+|o\s+|a\s+|voc[êe]\s+)?(?:encaminhar|passar|repassar|direcionar|transferir|conectar|chamar)\b[^.!?]{0,60}\b${DERMO_ALVO}\b` +
      String.raw`|\bj[áa]\s+(?:te\s+|lhe\s+)?(?:encaminhei|passei|repassei|direcionei|transferi|conectei|chamei)\b[^.!?]{0,60}\b${DERMO_ALVO}\b` +
      String.raw`|\b${DERMO_ALVO}\b[^.!?]{0,30}\b(?:vai|ir[áa]|entrar[áa])\s+(?:entrar\s+em\s+contato|continuar|assumir|te\s+atender|atender|falar\s+com\s+voc[êe]|te\s+chamar|em\s+contato)` +
      String.raw`|\b(?:j[áa]\s+)?est[áa]\s+com\s+(?:a\s+|nossa\s+)+${DERMO_ALVO}\b`,
    "i",
  );
  const offer = /\b(?:posso|podemos|quer|quiser|deseja|prefere|gostaria)\b|\b(?:se|caso)\s+(?:voc[êe]\s+)?(?:precisar|tiver|quiser|houver|necess)/i;
  return sentences.some((s) => positive.test(s) && !s.trim().endsWith("?") && !offer.test(s));
}

/** Motivo dermo a partir do assunto recente da cliente (preserva caso sensível); senão pedido de dermoconsultora. */
function dermoTargetFromHistory(history: HandoffHistoryMessage[]): HandoffTarget {
  const userTexts = history
    .filter((e) => (e.from_type ?? e.role) === "user")
    .map((e) => stripHandoffMarkers(e.content))
    .filter(Boolean)
    .slice(-5)
    .reverse();
  for (const t of userTexts) {
    const found = detectHandoffTarget(t);
    if (found?.destination === "dermoconsultant") return found;
  }
  return { reason: "dermoconsultora_request" as HandoffReason, destination: "dermoconsultant" };
}

/**
 * Promessa INEQUÍVOCA da Nina de que a Leticia vai receber o atendimento.
 * Avaliada frase a frase: perguntas, ofertas ("posso", "quer que eu") e
 * condicionais ("se precisar", "qualquer dúvida") não contam.
 */
export function isLeticiaPromise(text: string | null | undefined): boolean {
  if (!text) return false;
  const sentences = String(text).match(/[^.!?\n]+[.!?]*/g) ?? [];
  const LET = "let[íi]cia";
  const positive = new RegExp(
    String.raw`\b(?:vou|irei|vamos)\s+(?:te\s+|lhe\s+|o\s+|a\s+|voc[êe]\s+)?(?:encaminhar|passar|repassar|direcionar|transferir|conectar|chamar)\b[^.!?]{0,80}\b${LET}\b` +
      String.raw`|\bj[áa]\s+(?:te\s+|lhe\s+)?(?:encaminhei|passei|repassei|direcionei|transferi|conectei|chamei)\b[^.!?]{0,80}\b${LET}\b` +
      String.raw`|\b${LET}\b[^.!?]{0,30}\b(?:vai|ir[áa])\s+(?:continuar|assumir|entrar em contato|verificar|te atender|atender|falar|cuidar)`,
    "i",
  );
  const offer = /\b(?:posso|podemos|pode|quer|quiser|deseja|prefere|gostaria)\b|\b(?:se|caso)\s+(?:voc[êe]\s+)?(?:precisar|tiver|quiser|houver|necess)|qualquer\s+(?:d[úu]vida|coisa|problema)/i;
  return sentences.some((s) => positive.test(s) && !s.trim().endsWith("?") && !offer.test(s));
}

/** Motivo da Leticia a partir do assunto recente do cliente; genérico se não houver. */
function leticiaTargetFromHistory(history: HandoffHistoryMessage[]): HandoffTarget {
  const userTexts = history
    .filter((e) => (e.from_type ?? e.role) === "user")
    .map((e) => stripHandoffMarkers(e.content))
    .filter(Boolean)
    .slice(-5)
    .reverse();
  for (const t of userTexts) {
    const found = detectHandoffTarget(t);
    if (found?.destination === "financeiro" && isExpedicaoGrantReason(found.reason)) return found;
  }
  return { reason: "order_financial_question" as HandoffReason, destination: "financeiro" };
}

export async function applyResolvedHandoff(
  admin: Admin,
  params: {
    conversationId: string;
    contactId?: string | null;
    target: HandoffTarget;
    source: "structured" | "customer_intent" | "context" | "reaper" | "agent_promise";
    runId?: string | null;
    triggerMessageId?: string | null;
    triggerSnippet?: string | null;
  },
): Promise<{ applied: boolean; deduped?: boolean; destination: HandoffDestination }> {
  const { target } = params;
  const runtime = globalThis as typeof globalThis & {
    Deno?: { env?: { get?: (name: string) => string | undefined } };
  };
  const grantEnabled = (runtime.Deno?.env?.get?.("EXPEDICAO_CHAT_HANDOFF_ENABLED") ?? "false") === "true";

  if (target.destination === "financeiro" && grantEnabled && isExpedicaoGrantReason(target.reason)) {
    // Defesa idempotente entre orchestrator, callback tardio e reaper. A RPC atual
    // substitui grants; portanto não a repetimos quando o mesmo handoff já está ativo.
    const { data: existingConversation } = await admin
      .from("conversations")
      .select("ai_paused, human_takeover_required, handoff_type, handoff_reason")
      .eq("id", params.conversationId)
      .maybeSingle();
    if (
      existingConversation?.ai_paused === true &&
      existingConversation?.human_takeover_required === true &&
      existingConversation?.handoff_type === "financeiro" &&
      existingConversation?.handoff_reason === target.reason
    ) {
      const { data: activeGrant } = await admin
        .from("conversation_access_grants")
        .select("id")
        .eq("conversation_id", params.conversationId)
        .eq("reason", target.reason)
        .eq("is_active", true)
        .limit(1)
        .maybeSingle();
      if (activeGrant?.id) {
        console.log(`[handoff] dedup conv=${params.conversationId} motivo=${target.reason}`);
        return { applied: true, deduped: true, destination: target.destination };
      }
    }

    const { data, error } = await admin.rpc("apply_expedicao_handoff", {
      _conversation_id: params.conversationId,
      _reason: target.reason,
      _origin: "nina",
      _run_id: params.runId ?? null,
      _trigger_message_id: params.triggerMessageId ?? null,
      _trigger_snippet: params.triggerSnippet?.slice(0, 500) ?? null,
    });
    if (error) throw error;
    // Garantia: só considera aplicado se a Leticia ficou com acesso ativo.
    // Evita o estado "Nina prometeu Leticia" + "Leticia sem acesso".
    const { data: grantCheck, error: grantErr } = await admin
      .from("conversation_access_grants")
      .select("id")
      .eq("conversation_id", params.conversationId)
      .eq("is_active", true)
      .limit(1)
      .maybeSingle();
    if (grantErr || !grantCheck?.id) {
      console.error(`[handoff] FALHA: encaminhamento sem acesso ativo conv=${params.conversationId} motivo=${target.reason} source=${params.source}`);
      throw new Error("handoff_grant_missing");
    }
    console.log(`[handoff] expedição aplicada source=${params.source}:`, JSON.stringify(data));
    return { applied: true, destination: target.destination };
  }

  // Confirmação/promessa dermo é idempotente: se a conversa já está com uma
  // dermoconsultora atribuída, não escolhe outra.
  if (target.destination === "dermoconsultant" && (params.source === "context" || params.source === "agent_promise")) {
    const { data: cur } = await admin
      .from("conversations")
      .select("human_takeover_required, handoff_type, assigned_user_id")
      .eq("id", params.conversationId)
      .maybeSingle();
    if (cur?.human_takeover_required === true && cur?.handoff_type === "dermoconsultant" && cur?.assigned_user_id) {
      return { applied: true, deduped: true, destination: target.destination };
    }
  }

  const { outsideHours, weekday, hour } = target.destination === "dermoconsultant"
    ? isOutsideDermoHours()
    : { outsideHours: false, weekday: "", hour: 0 };
  await applyHandoff(admin, {
    conversationId: params.conversationId,
    contactId: params.contactId,
    destination: target.destination,
    reason: target.reason,
    runId: params.runId,
    snippet: params.triggerSnippet,
    triggerMessageId: params.triggerMessageId ?? null,
    outsideHours,
    extraMetadata: {
      reason_source: params.source,
      ...(target.destination === "dermoconsultant"
        ? { tz: "America/Sao_Paulo", weekday, hour }
        : {}),
    },
  });
  return { applied: true, destination: target.destination };
}

/**
 * Confirma que a resposta do agente declarou um encaminhamento já realizado.
 * Perguntas/ofertas de encaminhamento não autorizam o fallback sobre a mensagem
 * do cliente. O caminho estruturado não depende desta heurística.
 */
export function isConfirmedHandoffResponse(text: string): boolean {
  const confirmed = /\b(?:vou\s+(?:te\s+|lhe\s+)?(?:deixar|encaminhar|passar|conectar)\b|vou\s+(?:te\s+|lhe\s+)?deixar\s+com\b|j[áa]\s+(?:deixei|encaminhei|passei|conectei)\b)|deixar.{0,15}encaminhad[oa]|encaminhar (?:sua |seu )?(?:d[úu]vida|caso|atendimento|solicita[çc][ãa]o)|vou\s+chamar\s+(?:a\s+|o\s+)?(?:respons[áa]vel|dermoconsultora|especialista)\b|\b(?:j[áa]\s+)?(?:foi|foram|est[áa])\s+encaminhad[oa]s?\b|\bo?\s?encaminhamento\b[\s\S]{0,60}\b(?:j[áa]\s+)?(?:foi\s+feito|realizado|efetuado|conclu[íi]do|feito)\b/i;
  const askingOnly =
    /(?:voc[êe] (?:quer|prefere)|deseja|posso|quer)\b.{0,80}(?:encaminha(?:r|e)|deixar.{0,15}encaminhad|aguardar)/i;
  return confirmed.test(text) && !askingOnly.test(text);
}


/**
 * Resolve o team_member responsável pelo destino.
 * - dermoconsultant: usa public.pick_next_dermoconsultora() (round-robin por carga).
 * - demais: busca por e-mail em team_members ativos.
 */
export async function resolveAssignee(
  admin: Admin,
  destination: HandoffDestination,
  reason?: string,
): Promise<{ team_member_id: string | null; email: string | null; name: string | null; dermo_mode?: string; dermo_fallback?: boolean }> {
  if (destination === "dermoconsultant") {
    // Casos sensíveis → Laura direto (fora do balanceamento); demais → menor
    // carga de atendimentos ativos entre as cinco. O SQL decide e sinaliza o modo.
    const { data, error } = await admin.rpc("pick_dermo_assignee", { _reason: reason ?? null });
    if (error) console.error("[handoff] pick_dermo_assignee error:", error);
    const id = (typeof data === "object" && data ? data.team_member_id : null) ?? null;
    if (!id) return { team_member_id: null, email: null, name: null };
    if (data?.fallback) {
      console.warn(`[handoff] dermo fallback: motivo sensível "${reason}" mas sênior indisponível — caiu no balanceamento`);
    }
    const { data: tm } = await admin
      .from("team_members").select("id, email, name").eq("id", id).maybeSingle();
    return {
      team_member_id: id, email: tm?.email ?? null, name: tm?.name ?? null,
      dermo_mode: data?.mode ?? null, dermo_fallback: !!data?.fallback,
    };
  }

  const email = DESTINATION_EMAILS[destination];
  if (MASTER_EMAIL_BLOCKLIST.includes(email.toLowerCase())) {
    return { team_member_id: null, email: null, name: null };
  }
  const { data: tm, error } = await admin
    .from("team_members")
    .select("id, email, name, status")
    .ilike("email", email)
    .eq("status", "active")
    .maybeSingle();
  if (error) console.error("[handoff] team_member lookup error:", error);
  return { team_member_id: tm?.id ?? null, email: tm?.email ?? null, name: tm?.name ?? null };
}

/**
 * Aplica o handoff na conversa reutilizando as colunas/estruturas existentes.
 * Não altera nomes de etapas do pipeline.
 */
export async function applyHandoff(
  admin: Admin,
  params: {
    conversationId: string;
    contactId?: string | null;
    destination: HandoffDestination;
    reason: string;
    runId?: string | null;
    snippet?: string | null;
    triggerMessageId?: string | null;
    outsideHours?: boolean;
    humanStatus?: string | null;
    extraMetadata?: Record<string, unknown>;
  },
): Promise<{ team_member_id: string | null; destination: HandoffDestination }> {
  const assignee = await resolveAssignee(admin, params.destination, params.reason);
  const nowIso = new Date().toISOString();
  const isDermo = params.destination === "dermoconsultant";

  const update: Record<string, unknown> = {
    ai_paused: true,
    human_takeover_required: true,
    handoff_type: params.destination,
    handoff_reason: params.reason,
    handoff_created_at: nowIso,
    human_status:
      params.humanStatus ??
      (isDermo
        ? params.outsideHours
          ? "aguardando_dermoconsultora_proximo_horario"
          : "aguardando_dermoconsultora"
        : "aguardando_humano"),
    status: "paused",
    // Um novo handoff sempre representa um atendimento ativo novo,
    // mesmo que a conversa tenha sido finalizada anteriormente.
    attendance_finished: false,
    attendance_finished_at: null,
    attendance_finished_by: null,
  };
  if (isDermo) {
    update.requires_dermoconsultant = true;
    update.outside_dermoconsultant_hours = !!params.outsideHours;
  }
  if (assignee.team_member_id) {
    update.assigned_user_id = assignee.team_member_id;
    update.assigned_at = nowIso;
  }

  await admin.from("conversations").update(update).eq("id", params.conversationId);

  // Concessão de acesso da dermoconsultora (mesmo modelo da expedição):
  // sem grant ativo, a profissional não lê a conversa no Chat ao Vivo.
  if (isDermo && assignee.team_member_id) {
    const { data: grantRes, error: grantErr } = await admin.rpc("internal_grant_dermo_access", {
      _conversation_id: params.conversationId,
      _team_member_id: assignee.team_member_id,
      _reason: params.reason,
      _origin: "nina",
      _trigger_message_id: params.triggerMessageId ?? null,
      _trigger_snippet: params.snippet ?? null,
    });
    if (grantErr) console.error("[handoff] internal_grant_dermo_access error:", grantErr);
    else console.log(`[handoff] dermo grant: ${JSON.stringify(grantRes)}`);
  }

  // Concessão de acesso da Carla (parcerias / influenciadoras): mesmo modelo.
  if (params.destination === "parcerias" && assignee.team_member_id) {
    const { data: grantRes, error: grantErr } = await admin.rpc("internal_grant_parcerias_access", {
      _conversation_id: params.conversationId,
      _team_member_id: assignee.team_member_id,
      _reason: params.reason,
      _origin: "nina",
      _trigger_message_id: params.triggerMessageId ?? null,
      _trigger_snippet: params.snippet ?? null,
    });
    if (grantErr) console.error("[handoff] internal_grant_parcerias_access error:", grantErr);
    else console.log(`[handoff] parcerias grant: ${JSON.stringify(grantRes)}`);
  }

  await admin.from("conversation_handoff_events").insert({
    conversation_id: params.conversationId,
    event_type: isDermo ? "handoff_dermoconsultant" : `handoff_${params.destination}`,
    handoff_reason: params.reason,
    metadata: {
      run_id: params.runId ?? null,
      snippet: params.snippet?.slice(0, 200) ?? null,
      destination: params.destination,
      assigned_team_member_id: assignee.team_member_id,
      assigned_email: assignee.email,
      outside_hours: params.outsideHours ?? null,
      ...(isDermo
        ? { dermo_mode: assignee.dermo_mode ?? null, dermo_fallback: assignee.dermo_fallback ?? false }
        : {}),
      ...(params.extraMetadata ?? {}),
    },
  });

  // Pipeline: reutiliza a etapa existente (nome inalterado).
  if (params.contactId) {
    // Etapa por chave canônica (não pelo título) + responsável = destinatário.
    const { data: stageId } = await admin.rpc("pipeline_stage_id", { _key: "human_handoff" });
    if (stageId) {
      const dealUpdate: Record<string, unknown> = { stage_id: stageId, stage: "human_handoff" };
      if (assignee.team_member_id) dealUpdate.owner_id = assignee.team_member_id;
      await admin.from("deals").update(dealUpdate)
        .eq("contact_id", params.contactId).is("won_at", null).is("lost_at", null);
    }
  }

  console.log(
    `[handoff] conv=${params.conversationId} destino=${params.destination} motivo=${params.reason} assignee=${assignee.team_member_id ?? "none"}`,
  );
  return { team_member_id: assignee.team_member_id, destination: params.destination };
}

/** Horário comercial da dermoconsultora (America/Sao_Paulo): seg-qui 08-18, sex 08-17. */
export function isOutsideDermoHours(now: Date = new Date()): { outsideHours: boolean; weekday: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    weekday: "short",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const dayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const dow = dayMap[weekday] ?? 0;
  let withinHours = false;
  if (dow >= 1 && dow <= 4) withinHours = hour >= 8 && hour < 18;
  else if (dow === 5) withinHours = hour >= 8 && hour < 17;
  return { outsideHours: !withinHours, weekday, hour };
}
