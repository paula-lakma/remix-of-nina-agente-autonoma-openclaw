# Auditoria: Nina e códigos de rastreio (somente leitura)

Nada foi alterado: nenhum código, banco, função publicada ou mensagem enviada. As frases abaixo foram simuladas contra a regra atual, sem gravar nada.

## 1. Comportamento atual

Antes de a Nina "pensar", o servidor classifica a mensagem do cliente. Qualquer assunto de logística é encaminhado direto para a Letícia, com a frase fixa "Encaminhei sua solicitação para o time responsável. A Leticia vai continuar o atendimento por aqui." A Nina é pausada e a IA nem é consultada.

Resultado da simulação com a regra de hoje:

| Mensagem do cliente | Hoje |
|---|---|
| `AA123456789BR` | Letícia (`tracking_help`) |
| "onde vejo esse código AA123456789BR?" | Letícia (`tracking_help`) |
| "consegue rastrear pra mim?" + código | Letícia (`tracking_help`) |
| "onde rastreio esse código?" / "consegue ver esse rastreio?" | Letícia (`tracking_help`) |
| "como acompanho meu pedido?" | Letícia (`order_financial_question`) |
| "onde está meu pedido?" | Letícia (`where_is_my_order`) |
| "meu rastreio está atrasado" | Letícia (`tracking_help`) |
| "o rastreio não atualiza há vários dias" | Letícia (`tracking_no_update`) |
| "consta entregue e não recebi" | Letícia (`order_financial_question`) |
| "meu pedido voltou" / "deu problema na entrega" / "quero falar com alguém sobre meu pedido" | Letícia |
| "transportadora não encontrou meu endereço" | Letícia (`carrier_question`) |
| "código não funciona" / "meu código não funciona" | **nada detectado** — vai para a IA responder livremente |
| "obrigada" logo depois de um código | Letícia (herda o código da mensagem anterior) |

Volume já registrado: 39 conversas encaminhadas como `tracking_help`, 13 como `carrier_question`, 9 como `where_is_my_order`.

## 2. Arquivos e funções envolvidos

- `supabase/functions/_shared/handoff.ts`
  - `LOGISTICS_REASON_MATRIX` — a linha `tracking_help` casa a palavra "rastreio/rastrear" **ou** um código no formato Correios (2 letras + 9 dígitos + 2 letras). É o único detector de código de rastreio.
  - `detectHandoffTarget` / `detectHandoffTargetFromHistory` — classificação e herança de contexto em respostas curtas.
  - `resolveHandoffDecision`, `isLeticiaPromise`, `leticiaTargetFromHistory` — rede de segurança da promessa.
  - `TRACKING_HANDOFF_PROMPT` — instrução anexada à Nina: "dúvida genérica de rastreio -> tracking_help" e "como acompanho meu pedido -> where_is_my_order".
- `supabase/functions/nina-orchestrator/index.ts` — bloco do encaminhamento determinístico (antes da IA) e garantia promessa → encaminhamento.
- `supabase/functions/nina-reply/index.ts` — reaplica `resolveHandoffDecision` na resposta que volta da IA.
- `supabase/functions/_shared/shopify.ts` — `resolveCarrier` (Correios/Jadlog/indeterminado), já usada nos avisos automáticos de envio.
- Testes atuais que fixam a regra antiga: `src/__tests__/leticia-promise-handoff.test.ts` (bloco "código de rastreio sozinho -> Leticia") e `handoff-classification-matrix.test.ts`.

## 3. Por que um código gera encaminhamento ou resposta incorreta

- **Encaminhamento desnecessário:** foi a regra pedida no Passo A (código sozinho → `tracking_help`). Ela não distingue "quero consultar" de "tenho um problema".
- **Impressão de que alguém vai consultar:** a frase fixa promete que a Letícia continua o atendimento, mesmo quando o cliente só queria saber onde acompanhar.
- **Risco de resposta inventada:** não vem das instruções — o texto de instruções da Nina (19.588 caracteres) não cita rastreio, transportadora, Correios nem Jadlog, e não diz que ela consegue rastrear. O risco está nos casos que escapam do detector (ex.: "código não funciona", ou um código Jadlog de 9 dígitos), que vão para a IA sem nenhuma orientação sobre rastreio.
- **Herança de contexto:** um "obrigada" depois do código encaminha para a Letícia, porque o código anterior é reaproveitado.

## 4. Ponto mínimo a alterar

Dois arquivos, sem migration e sem mexer no banco:

1. `_shared/handoff.ts` — nova função pura que reconhece "consulta simples de rastreio"; ajuste em `detectHandoffTarget`/`detectHandoffTargetFromHistory` para que essa consulta não vire encaminhamento nem seja herdada por uma resposta curta; ampliação dos sinais de problema; atualização do texto `TRACKING_HANDOFF_PROMPT`.
2. `nina-orchestrator/index.ts` — antes do bloco de encaminhamento, se for consulta simples: enviar a orientação com texto fixo, marcar a mensagem como processada e encerrar. Sem IA, sem pausar a Nina, sem acesso para a Letícia.

`nina-reply` não precisa mudar: a consulta simples é respondida antes de a IA ser acionada, e a rede de segurança da promessa continua igual.

Texto fixo (em vez de gerado pela IA) é o que garante que nenhum status, cidade ou previsão seja inventado.

## 5. Como separar consulta simples de problema logístico

**Consulta simples** = a mensagem tem um código de rastreio (mesmo formato já usado hoje) ou pergunta como/onde rastrear ou acompanhar, **e não tem nenhum sinal de problema**, nem assunto da Paula ou da Carla.

**Sinais de problema** (qualquer um mantém o encaminhamento à Letícia): atrasado/demorando; não atualiza/parado/sem atualização; não chegou/não recebi/não entregaram; consta entregue; voltou/devolvido; endereço não encontrado; código ou link não funciona/inválido/erro/não encontrado; "problema"; pedido de falar com alguém/atendente.

Decisões que proponho (ajuste se discordar):

- "como acompanho meu pedido?" passa a ser consulta simples (você listou no grupo A).
- "onde está meu pedido?" **com** código → consulta simples. **Sem** código → continua indo para a Letícia, como hoje.
- "código não funciona" (hoje não detectado) passa a ir para a Letícia como `tracking_code_invalid`.
- Depois de uma consulta simples, "obrigada"/"sim" não encaminha mais para a Letícia.
- Formato de código reconhecido continua só o dos Correios; nenhum formato novo.

Respostas fixas:

- Sem transportadora conhecida: "Esse é o seu código de rastreio. Para acompanhar a atualização da entrega, é só inserir esse código diretamente no site da transportadora responsável pelo envio."
- Com transportadora conhecida: mesma frase terminando em "no site dos Correios" / "no site da Jadlog".
- Pergunta sem código: orientação equivalente, sem citar código.

### Transportadora

Existe informação confiável: os registros de envio já guardam o código normalizado com a transportadora (1.251 + 313 Correios, 1.012 Jadlog; o restante vem como "Frenet", "Other", "Outra", "UPS" ou indeterminado). Proposta: citar a transportadora **somente** quando o código enviado pelo cliente existir nesses registros e a transportadora resolvida for Correios ou Jadlog. Em qualquer outro caso (código desconhecido, "Other", "Frenet", falha na consulta), usar o texto genérico. Nada é deduzido só pelo formato do código.

## 6. Impacto na regra da Letícia

- Todos os casos do grupo B continuam indo para a Letícia, com os mesmos motivos.
- Precedência Paula/Carla inalterada.
- Rede de segurança da promessa (`agent_promise`) inalterada.
- Lista "Exceções Letícia", prioridade CRÍTICO/ALTO, janela de 24h e modelo de retomada: sem mudança.
- Muda de propósito a regra do Passo A: código sozinho deixa de encaminhar. As conversas já encaminhadas não são tocadas.
- Efeito esperado: menos conversas simples na fila da Letícia.

## 7. Testes

Novo arquivo `src/__tests__/tracking-simple-lookup.test.ts`:

1. `AA123456789BR` → orientação, sem encaminhamento.
2. "onde vejo esse código AA123456789BR?" → orientação.
3. "consegue rastrear pra mim?" + código → orientação.
4. código com Correios/Jadlog conhecido → cita a transportadora certa.
5. código desconhecido, ou registrado como "Other"/"Frenet", ou consulta com erro → texto genérico.
6. "meu rastreio está atrasado" → Letícia.
7. "consta entregue e não recebi" → Letícia.
8. "código não funciona" → Letícia.
9. consulta simples → nenhum acesso concedido à Letícia, Nina não pausada.
10. as respostas fixas não contêm status, cidade, previsão nem "consultei/verifiquei/vou consultar".
11. "obrigada" depois de consulta simples → sem encaminhamento.
12. demais frases do grupo B (voltou, endereço não encontrado, problema na entrega, falar com alguém, não atualiza) → Letícia.

Atualizar o bloco antigo de `leticia-promise-handoff.test.ts` (código sozinho → Letícia) e a linha correspondente em `handoff-classification-matrix.test.ts`. Rodar a suíte completa e a checagem de tipos.

## 8. Build mínimo recomendado

1. `handoff.ts`: função de consulta simples, sinais de problema, ajuste da herança de contexto, novo texto de instrução.
2. `nina-orchestrator/index.ts`: resposta fixa antes do encaminhamento + busca da transportadora nos registros de envio.
3. Testes acima.
4. Publicar somente `nina-orchestrator` e `nina-reply` (este último só por compartilhar o arquivo de regras).
5. Atualizar a regra correspondente nas notas técnicas do projeto.

Sem migration, sem alteração de dados, sem mensagem real de teste.

## 9. Confirmação

Nada foi alterado nesta auditoria. Aguardando sua aprovação para o Build.
