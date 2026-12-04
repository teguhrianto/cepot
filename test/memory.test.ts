import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import type { CepotAgent } from "../src/agent/cepot-agent";
import { MemoryStore, ftsQuery } from "../src/memory/store";

let n = 0;
const stub = () => env.CEPOT.getByName(`memory-test-${n++}`);
const NOW = Date.UTC(2026, 11, 3, 10, 0, 0);

function withStore(fn: (store: MemoryStore, tick: (ms: number) => void) => void): Promise<void> {
  return runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
    let now = NOW;
    fn(new MemoryStore(state.storage.sql, () => now), (ms) => (now += ms));
  });
}

describe("MemoryStore", () => {
  it("remember then search finds the memory", () =>
    withStore((store) => {
      const m = store.remember("workspace", "fact", "Pelanggan sering menanyakan syarat paspor anak");
      expect(m).toMatchObject({ scope: "workspace", kind: "fact", updatedAt: NOW });
      expect(store.search("paspor", ["workspace"]).map((x) => x.id)).toEqual([m.id]);
      expect(store.get(m.id)?.text).toContain("paspor");
    }));

  it("update returns a new id and hides the old version", () =>
    withStore((store) => {
      const old = store.remember("workspace", "preference", "Audiens kita ibu-ibu 35-55");
      const next = store.update(old.id, "Audiens kita ibu-ibu 30-50");
      expect(next).not.toBeNull();
      expect(next!.id).not.toBe(old.id);
      expect(next).toMatchObject({ scope: "workspace", kind: "preference", text: "Audiens kita ibu-ibu 30-50" });
      expect(store.get(old.id)).toBeNull();
      expect(store.get(next!.id)?.text).toBe("Audiens kita ibu-ibu 30-50");
      expect(store.search("audiens", ["workspace"]).map((x) => x.id)).toEqual([next!.id]);
      expect(store.search("35", ["workspace"])).toEqual([]);
      expect(store.list(["workspace"]).map((x) => x.id)).toEqual([next!.id]);
      expect(store.recentPreferences(["workspace"]).map((x) => x.id)).toEqual([next!.id]);
    }));

  it("update returns null for a missing, deleted or superseded memory", () =>
    withStore((store) => {
      expect(store.update(999, "x")).toBeNull();
      const a = store.remember("workspace", "fact", "alpha");
      store.forget(a.id);
      expect(store.update(a.id, "beta")).toBeNull();
      const b = store.remember("workspace", "fact", "gamma");
      store.update(b.id, "delta");
      expect(store.update(b.id, "epsilon")).toBeNull();
    }));

  it("forget soft-deletes: get is null and search misses it", () =>
    withStore((store) => {
      const m = store.remember("workspace", "fact", "Toko tutup hari Minggu");
      expect(store.search("toko", ["workspace"])).toHaveLength(1);
      expect(store.forget(m.id)).toBe(true);
      expect(store.get(m.id)).toBeNull();
      expect(store.search("toko", ["workspace"])).toEqual([]);
      expect(store.list(["workspace"])).toEqual([]);
      expect(store.forget(m.id)).toBe(false);
      expect(store.forget(12345)).toBe(false);
    }));

  it("forget does not touch a superseded version", () =>
    withStore((store) => {
      const old = store.remember("workspace", "fact", "satu");
      store.update(old.id, "dua");
      expect(store.forget(old.id)).toBe(false);
    }));

  it("filters by scope", () =>
    withStore((store) => {
      store.remember("user:222", "preference", "Suka gaya bahasa santai");
      const mine = store.remember("user:111", "preference", "Suka gaya bahasa formal");
      const shared = store.remember("workspace", "fact", "Gaya bahasa brand: ramah");
      const scopes = ["workspace", "user:111"] as const;
      const ids = store.search("gaya bahasa", [...scopes]).map((x) => x.id).sort();
      expect(ids).toEqual([mine.id, shared.id].sort());
      expect(store.list([...scopes]).map((x) => x.scope).sort()).toEqual(["user:111", "workspace"]);
      expect(store.recentPreferences([...scopes]).map((x) => x.id)).toEqual([mine.id]);
      expect(store.search("gaya", [])).toEqual([]);
    }));

  it("orders list and recentPreferences newest first and honors limits", () =>
    withStore((store, tick) => {
      const a = store.remember("workspace", "preference", "pref a");
      tick(1000);
      const b = store.remember("workspace", "preference", "pref b");
      tick(1000);
      const c = store.remember("workspace", "fact", "fact c");
      expect(store.list(["workspace"]).map((x) => x.id)).toEqual([c.id, b.id, a.id]);
      expect(store.list(["workspace"], 2).map((x) => x.id)).toEqual([c.id, b.id]);
      expect(store.recentPreferences(["workspace"]).map((x) => x.id)).toEqual([b.id, a.id]);
      expect(store.recentPreferences(["workspace"], 1).map((x) => x.id)).toEqual([b.id]);
    }));

  it("ranks the better match first and honors the search limit", () =>
    withStore((store) => {
      store.remember("workspace", "fact", "paspor");
      store.remember("workspace", "fact", "banyak kata lain lain lain lain lain lain paspor lain lain");
      const hits = store.search("paspor", ["workspace"]);
      expect(hits[0]!.text).toBe("paspor");
      expect(store.search("paspor", ["workspace"], 1)).toHaveLength(1);
    }));

  it("never throws on FTS syntax characters", () =>
    withStore((store) => {
      store.remember("workspace", "fact", "paspor dan visa");
      for (const q of ['"', "*", "- paspor", "(paspor", "paspor)", "a:b", "^paspor", "NEAR(paspor visa)", "paspor AND", "OR", 'Bu "A" - paspor*']) {
        expect(() => store.search(q, ["workspace"])).not.toThrow();
      }
      expect(store.search("NEAR paspor AND visa", ["workspace"])).toHaveLength(1);
      expect(store.search("? !", ["workspace"])).toEqual([]);
    }));
});

describe("ftsQuery", () => {
  it("quotes words and strips quotes and operators", () => {
    const q = ftsQuery('Bu "A" - paspor*');
    expect(q).toBe('"Bu" OR "paspor"');
    expect(q).not.toMatch(/[*\-^:()]/);
  });

  it("returns null when no usable word remains", () => {
    expect(ftsQuery("a ?")).toBeNull();
    expect(ftsQuery("")).toBeNull();
    expect(ftsQuery('" * -')).toBeNull();
  });
});
