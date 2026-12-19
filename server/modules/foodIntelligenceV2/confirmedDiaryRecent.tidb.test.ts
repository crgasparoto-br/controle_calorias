import { randomUUID } from "node:crypto";
import { createConnection, type ResultSetHeader } from "mysql2/promise";
import { describe, expect, it } from "vitest";
import { confirmedDiaryMysqlReader, readConfirmedDiaryRecentPreview as read } from "./confirmedDiaryRecent.preview";

describe.skipIf(process.env.FOOD_V2_CONFIRMED_DIARY_TIDB !== "1")("Confirmed diary read against disposable TiDB", () => {
  it("distinguishes confirmed empty from a query error and enforces owner/status at the database", async () => {
    if (process.env.CI !== "true" || process.env.GITHUB_ACTIONS !== "true") {
      throw new Error("This fixture requires the isolated GitHub Actions runner");
    }
    const conn = await createConnection({
      host: "127.0.0.1", port: 4000, user: "root", database: "ci_foodv2_recent_lifecycle",
      timezone: "Z", dateStrings: false,
    });
    try {
      await conn.query("SET time_zone = '+00:00'");
      await conn.beginTransaction();
      const suffix = randomUUID();
      async function addUser(label: string) {
        const [row] = await conn.execute<ResultSetHeader>(
          "INSERT INTO users (openId, name) VALUES (?, ?)", [`ci-diary-${label}-${suffix}`, "Fixture"]
        );
        return row.insertId;
      }
      const owner = await addUser("owner");
      const other = await addUser("other");
      const draftOnly = await addUser("draft");
      async function addItem(user: number, status: "draft" | "confirmed", label: string, stamp: string) {
        const [meal] = await conn.execute<ResultSetHeader>(
          "INSERT INTO meals (userId, status, mealLabel, occurredAt) VALUES (?, ?, ?, ?)", [user, status, label, stamp]
        );
        const [item] = await conn.execute<ResultSetHeader>(
          `INSERT INTO mealItems
             (mealId, foodName, canonicalName, portionText, quantity, unit, servings,
              estimatedGrams, calories, protein, carbs, fat, confidence)
             VALUES (?, ?, ?, '100 g', 100, 'g', 1, 100, 125, 4, 25, 1, 1)`,
          [meal.insertId, label, label]
        );
        return item.insertId;
      }
      const kept = await addItem(owner, "confirmed", "Fixture confirmed", "2026-01-03 10:00:00");
      await addItem(owner, "draft", "Fixture draft", "2026-01-03 12:00:00");
      await addItem(other, "confirmed", "Fixture other", "2026-01-03 14:00:00");
      await addItem(draftOnly, "draft", "Fixture draft-only", "2026-01-03 16:00:00");
      const reader = confirmedDiaryMysqlReader((sql, params) => conn.execute(sql, params));
      expect(await read(owner, reader)).toEqual({ kind: "complete", rows: [{
        diaryItemId: kept, canonicalName: "Fixture confirmed", foodName: "Fixture confirmed",
        foodCatalogId: null, occurredAt: new Date("2026-01-03T10:00:00Z"),
      }] });
      expect(await read(draftOnly, reader)).toEqual({ kind: "complete", rows: [] });
      const failed = confirmedDiaryMysqlReader(() => conn.execute(
        "SELECT id FROM ci_confirmed_diary_intentionally_missing_fixture"
      ));
      expect(await read(owner, failed)).toEqual({ kind: "unavailable" });
      expect(await read(owner, null)).toEqual({ kind: "unavailable" });
    } finally {
      try { await conn.rollback(); } finally { await conn.end(); }
    }
  }, 30000);
});
