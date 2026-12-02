import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectHandoffTarget,
  detectHandoffTargetFromHistory,
  detectSimpleTrackingLookup,
  isLeticiaPromise,
  reliableCarrierFromRecord,
  resolveHandoffDecision,
  resolveTrackingCarrier,
  trackingLookupReply,
} from "../../supabase/functions/_shared/handoff";

const GENERIC =
  "Esse é o seu código de rastreio. Para acompanhar a atualização da entrega, é só inserir esse código diretamente no site da transportadora responsável pelo envio.";
const CORREIOS =
  "Esse é o seu código de rastreio. Para acompanhar a atualização da entrega, é só inserir esse código diretamente no site dos Correios.";
const JADLOG =
  "Esse é o seu código de rastreio. Para acompanhar a atualização da entrega, é só inserir esse código diretamente no site da Jadlog.";
const NO_CODE =
  "Para acompanhar a atualização da entrega, utilize o seu código de rastreio diretamente no site da transportadora responsável pelo envio.";

/** Registro de envio simulado: código normalizado -> transportadora gravada. */
function fakeDb(rows: Record<string, string | null>, opts: { error?: boolean; throws?: boolean } = {}) {
  return {
    from: (table: string) => {
      expect(table).toBe("tracking_send_locks");
      let key = "";
      const q: any = {
        select: () => q,
        eq: (_col: string, value: string) => { key = value; return q; },
        maybeSingle: async () => {
          if (opts.throws) throw new Error("db down");
          if (opts.error) return { data: null, error: { message: "boom" } };
          return { data: key in rows ? { carrier: rows[key] } : null, error: null };
        },
      };
      return q;
    },
  };
}

describe("consulta simples de rastreio", () => {
  it("código sozinho é consulta simples e não chama a Leticia", () => {
    expect(detectSimpleTrackingLookup("AA123456789BR")).toEqual({ code: "AA123456789BR" });
    expect(detectHandoffTarget("AA123456789BR")).toBeNull();
    expect(detectHandoffTargetFromHistory("AA123456789BR", [])).toBeNull();
  });

  it.each([
    "onde vejo esse código AA123456789BR?",
    "consegue rastrear pra mim? AA123456789BR",
    "esse é meu código aa123456789br",
    "onde está meu pedido? AA123456789BR",
  ])("com código, sem problema: %s", (t) => {
    expect(detectSimpleTrackingLookup(t)).toEqual({ code: "AA123456789BR" });
    expect(detectHandoffTarget(t)).toBeNull();
  });

  it.each([
    "como acompanho meu pedido?",
    "onde rastreio esse código?",
    "consegue ver esse rastreio?",
  ])("pergunta genérica sem código: %s", (t) => {
    expect(detectSimpleTrackingLookup(t)).toEqual({ code: null });
    expect(detectHandoffTarget(t)).toBeNull();
  });

  it('"onde está meu pedido?" sem código continua com a Leticia', () => {
    expect(detectSimpleTrackingLookup("onde está meu pedido?")).toBeNull();
    expect(detectHandoffTarget("onde está meu pedido?")).toEqual({ reason: "where_is_my_order", destination: "financeiro" });
  });

  it.each(["como faço para comprar?", "onde consulto o preço?", "como acompanho meu tratamento?", "ABC123"])(
    "não é consulta de rastreio: %s",
    (t) => expect(detectSimpleTrackingLookup(t)).toBeNull(),
  );
});

describe("problema logístico continua com a Leticia", () => {
  it.each([
    "meu rastreio está atrasado",
    "o rastreio não atualiza há vários dias",
    "consta entregue e não recebi",
    "código não funciona",
    "meu código não funciona",
    "meu código de rastreio é inválido",
    "rastreio não encontrado",
    "erro no rastreio",
    "meu pedido voltou",
    "transportadora não encontrou meu endereço",
    "deu problema na entrega",
    "quero falar com alguém sobre meu pedido",
    "AA123456789BR não chegou",
    "AA123456789BR está parado há vários dias",
    "AA123456789BR endereço não encontrado",
    "AA123456789BR o link não funciona",
    "AA123456789BR tá demorando",
    "AA123456789BR foi devolvido",
  ])("%s", (t) => {
    expect(detectSimpleTrackingLookup(t)).toBeNull();
    expect(detectHandoffTarget(t)?.destination).toBe("financeiro");
  });

  it("código de cupom que não funciona não vira rastreio", () => {
    expect(detectHandoffTarget("o código do meu cupom de desconto não funciona")?.reason).not.toBe("tracking_code_invalid");
  });

  it("reembolso com código continua com a Paula", () => {
    expect(detectSimpleTrackingLookup("quero reembolso AA123456789BR")).toBeNull();
    expect(detectHandoffTarget("quero reembolso AA123456789BR")?.destination).toBe("comercial");
  });
});

describe("transportadora só pelos registros de envio", () => {
  it("Correios conhecido cita Correios", async () => {
    const carrier = await resolveTrackingCarrier(fakeDb({ AA123456789BR: "correios" }), "aa123456789br");
    expect(carrier).toBe("correios");
    expect(trackingLookupReply({ hasCode: true, carrier })).toBe(CORREIOS);
  });

  it("Jadlog conhecido cita Jadlog", async () => {
    const carrier = await resolveTrackingCarrier(fakeDb({ AA123456789BR: "jadlog" }), "AA123456789BR");
    expect(carrier).toBe("jadlog");
    expect(trackingLookupReply({ hasCode: true, carrier })).toBe(JADLOG);
  });

  it("código desconhecido usa o texto genérico, mesmo no formato dos Correios", async () => {
    const carrier = await resolveTrackingCarrier(fakeDb({}), "AA123456789BR");
    expect(carrier).toBeNull();
    expect(trackingLookupReply({ hasCode: true, carrier })).toBe(GENERIC);
  });

  it.each(["Frenet", "Other", "Outra", "UPS", "indeterminado", "", null])("registro %s usa o texto genérico", async (name) => {
    expect(reliableCarrierFromRecord(name)).toBeNull();
    const carrier = await resolveTrackingCarrier(fakeDb({ AA123456789BR: name }), "AA123456789BR");
    expect(trackingLookupReply({ hasCode: true, carrier })).toBe(GENERIC);
  });

  it("falha na consulta usa o texto genérico", async () => {
    expect(await resolveTrackingCarrier(fakeDb({ AA123456789BR: "correios" }, { error: true }), "AA123456789BR")).toBeNull();
    expect(await resolveTrackingCarrier(fakeDb({ AA123456789BR: "correios" }, { throws: true }), "AA123456789BR")).toBeNull();
  });

  it("pergunta sem código não afirma que existe um código na mensagem", () => {
    expect(trackingLookupReply({ hasCode: false })).toBe(NO_CODE);
    expect(trackingLookupReply({ hasCode: false, carrier: "correios" })).toBe(NO_CODE);
  });
});

describe("resposta fixa nunca inventa nada", () => {
  const replies = [GENERIC, CORREIOS, JADLOG, NO_CODE];
  it.each(replies)("sem status, cidade ou previsão: %s", (r) => {
    expect(r).not.toMatch(/est[áa]\s+em|a caminho|em tr[âa]nsito|saiu para|postad|entregue|chega(?:r[áa])?\s|previs[ãa]o|prazo|dias?\s+[úu]teis|\d/i);
  });
  it.each(replies)("não afirma que consultou, verificou ou vai consultar: %s", (r) => {
    expect(r).not.toMatch(/consultei|verifiquei|chequei|conferi|vou\s+(?:consultar|verificar|checar|conferir)|j[áa]\s+(?:consultei|verifiquei)/i);
  });
  it.each(replies)("não promete a Leticia: %s", (r) => {
    expect(isLeticiaPromise(r)).toBe(false);
  });
});

describe("consulta simples não vira encaminhamento", () => {
  it.each(["obrigada", "obrigado", "obg", "valeu", "sim"])('"%s" depois do código não encaminha', (w) => {
    const history = [
      { from_type: "user", content: "AA123456789BR" },
      { from_type: "nina", content: GENERIC },
    ];
    expect(detectHandoffTargetFromHistory(w, history)).toBeNull();
    expect(resolveHandoffDecision({ agentContent: "De nada!", currentUserText: w, history }).target).toBeNull();
  });

  it("herança de contexto de problema real continua valendo", () => {
    const history = [{ from_type: "user", content: "meu pedido não chegou" }];
    expect(detectHandoffTargetFromHistory("sim", history)).toEqual({ reason: "where_is_my_order", destination: "financeiro" });
  });

  it("nenhuma decisão de encaminhamento (sem pausa da Nina, sem acesso da Leticia)", () => {
    const d = resolveHandoffDecision({ agentContent: GENERIC, currentUserText: "AA123456789BR", history: [] });
    expect(d.target).toBeNull();
  });

  it("orquestrador responde antes do encaminhamento e da IA, sem aplicar handoff", () => {
    const src = readFileSync(resolve(__dirname, "../../supabase/functions/nina-orchestrator/index.ts"), "utf8");
    const start = src.indexOf("const simpleLookup = detectSimpleTrackingLookup(");
    const handoff = src.indexOf("const deterministicTarget = detectHandoffTargetFromHistory(");
    expect(start).toBeGreaterThan(-1);
    expect(start).toBeLessThan(handoff);
    const block = src.slice(start, handoff);
    expect(block).toContain("return;");
    expect(block).not.toMatch(/applyResolvedHandoff|ai_paused|human_takeover|callLovableAI|hooks\/agent/);
  });
});
