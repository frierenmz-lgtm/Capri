import { describe, expect, it, vi } from "vitest";
import type { UserClient } from "@/lib/auth-request.server";
import {
  MAX_CHAT_MESSAGES_PER_DAY,
  MAX_CHAT_MESSAGES_PER_MINUTE,
  burstLimitMessage,
  dailyLimitMessage,
  isBurstLimitReached,
  isDailyLimitReached,
  usageDayKey,
} from "@/lib/usage-limits";
import {
  ChatUsageLimitError,
  checkChatUsage,
  recordChatUsage,
} from "@/lib/usage-limits.server";

function usageClient(opts: {
  daily?: number | null;
  dailyError?: boolean;
  burst?: number;
  burstError?: boolean;
  rpcError?: boolean;
}) {
  const rpc = vi.fn(async () => ({
    error: opts.rpcError ? new Error("rpc falló") : null,
  }));
  const maybeSingle = vi.fn(async () => ({
    data:
      opts.dailyError || opts.daily === null || opts.daily === undefined
        ? null
        : { chat_messages: opts.daily },
    error: opts.dailyError ? new Error("lectura falló") : null,
  }));
  const gte = vi.fn(async () => ({
    count: opts.burstError ? null : (opts.burst ?? 0),
    error: opts.burstError ? new Error("conteo falló") : null,
  }));
  const from = vi.fn((table: string) =>
    table === "usage_daily"
      ? { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle }) }) }) }
      : { select: () => ({ eq: () => ({ eq: () => ({ gte }) }) }) },
  );
  const supabase = { from, rpc } as unknown as UserClient;
  return { supabase, rpc, maybeSingle, gte };
}

describe("límites de uso", () => {
  it("usa la fecha de Ciudad de México para el día", () => {
    // 05:30 UTC del 28 son las 23:30 CST del 27.
    expect(usageDayKey(new Date("2026-11-28T05:30:00Z"))).toBe("2026-11-27");
    expect(usageDayKey(new Date("2026-11-28T12:00:00Z"))).toBe("2026-11-28");
    expect(usageDayKey(new Date("2026-06-15T18:00:00Z"))).toBe("2026-06-15");
  });

  it("el límite diario se alcanza justo en 100 mensajes", () => {
    expect(isDailyLimitReached(99)).toBe(false);
    expect(isDailyLimitReached(100)).toBe(true);
    expect(isDailyLimitReached(101)).toBe(true);
    expect(isDailyLimitReached(99, MAX_CHAT_MESSAGES_PER_DAY)).toBe(false);
  });

  it("el límite por minuto se alcanza justo en 10 mensajes", () => {
    expect(isBurstLimitReached(9)).toBe(false);
    expect(isBurstLimitReached(10)).toBe(true);
    expect(isBurstLimitReached(9, MAX_CHAT_MESSAGES_PER_MINUTE)).toBe(false);
  });

  it("los mensajes al usuario mencionan el límite", () => {
    expect(dailyLimitMessage()).toContain("100");
    expect(burstLimitMessage()).toContain("rápido");
  });

  it("bloquea con 429 al llegar a 100 mensajes en el día", async () => {
    const { supabase } = usageClient({ daily: 100, burst: 0 });
    await expect(checkChatUsage(supabase, "user-1")).rejects.toMatchObject({
      name: "ChatUsageLimitError",
      status: 429,
    });
    await expect(checkChatUsage(supabase, "user-1")).rejects.toThrow("100");
  });

  it("bloquea con 429 al enviar 10 mensajes en un minuto", async () => {
    const { supabase } = usageClient({ daily: 99, burst: 10 });
    await expect(checkChatUsage(supabase, "user-1")).rejects.toBeInstanceOf(
      ChatUsageLimitError,
    );
    await expect(checkChatUsage(supabase, "user-1")).rejects.toThrow("rápido");
  });

  it("permite el turno con 99 en el día y 9 en el minuto, y sin fila de uso", async () => {
    const { supabase } = usageClient({ daily: 99, burst: 9 });
    await expect(checkChatUsage(supabase, "user-1")).resolves.toBeUndefined();
    const fresh = usageClient({ daily: null, burst: 0 });
    await expect(checkChatUsage(fresh.supabase, "user-1")).resolves.toBeUndefined();
  });

  it("si la lectura falla, el turno sigue (fails open) y queda registrado", async () => {
    const dailyDown = usageClient({ dailyError: true, burst: 0 });
    await expect(checkChatUsage(dailyDown.supabase, "user-1")).resolves.toBeUndefined();
    const burstDown = usageClient({ daily: 0, burstError: true });
    await expect(checkChatUsage(burstDown.supabase, "user-1")).resolves.toBeUndefined();
  });

  it("registra un turno con el RPC y la fecha de hoy", async () => {
    const { supabase, rpc } = usageClient({});
    await recordChatUsage(supabase);
    expect(rpc).toHaveBeenCalledWith("increment_usage_daily", {
      p_day: usageDayKey(),
      p_chat_messages: 1,
      p_web_searches: 0,
    });
  });

  it("si el RPC falla, registrar no rompe el turno", async () => {
    const { supabase } = usageClient({ rpcError: true });
    await expect(recordChatUsage(supabase)).resolves.toBeUndefined();
  });
});
