import type { VFile } from "../patch";

const t = (text: string): VFile => ({ kind: "text", text });

/** A 16x16 orange square with a darker border, as a PNG. */
export const LOGO_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAIElEQVR4nGPYEmBEEmIgU8PN8nCCaFTDqAZiNNAwtQIAqxR1oDvsFygAAAAASUVORK5CYII=";

const invoiceTable = `import { useState } from "react";
import { formatMoney } from "../lib/format";
import type { Invoice } from "../lib/api";

interface Props {
  invoices: Invoice[];
  onOpen(id: string): void;
}

export function InvoiceTable({ invoices, onOpen }: Props) {
  const [sort, setSort] = useState<"date" | "amount">("date");
  const rows = [...invoices].sort((a, b) =>
    sort === "date" ? b.issuedAt - a.issuedAt : b.amount - a.amount,
  );
  return (
    <table className="invoices">
      <thead>
        <tr>
          <th onClick={() => setSort("date")}>Date</th>
          <th>Customer</th>
          <th onClick={() => setSort("amount")}>Amount</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((inv) => (
          <tr key={inv.id} onClick={() => onOpen(inv.id)}>
            <td>{new Date(inv.issuedAt).toLocaleDateString()}</td>
            <td>{inv.customer}</td>
            <td>{formatMoney(inv.amount, inv.currency)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
`;

const invoiceTableWorking = invoiceTable
  .replace('import { useState } from "react";', 'import { useMemo, useState } from "react";')
  .replace(
    "  const rows = [...invoices].sort((a, b) =>\n    sort === \"date\" ? b.issuedAt - a.issuedAt : b.amount - a.amount,\n  );",
    "  const rows = useMemo(\n    () =>\n      [...invoices].sort((a, b) =>\n        sort === \"date\" ? b.issuedAt - a.issuedAt : b.amount - a.amount,\n      ),\n    [invoices, sort],\n  );",
  );

const readme = `# Acme Web

The customer dashboard for Acme Billing.

## Getting started

\`\`\`bash
npm install
npm run dev
\`\`\`

## Scripts

- \`npm run dev\`: start the dev server on port 5173
- \`npm test\`: run the unit tests
- \`npm run lint\`: check the code
`;

const acmeHead: Record<string, VFile> = {
  ".gitignore": t("node_modules\ndist\n.env\n"),
  "README.md": t(readme),
  "package.json": t(`{
  "name": "acme-web",
  "private": true,
  "version": "1.4.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc -b && vite build",
    "test": "vitest run",
    "lint": "eslint ."
  },
  "dependencies": {
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  "devDependencies": {
    "typescript": "^5.6.0",
    "vite": "^6.0.0",
    "vitest": "^2.1.0"
  }
}
`),
  "tsconfig.json": t(`{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "jsx": "react-jsx",
    "strict": true
  },
  "include": ["src"]
}
`),
  "index.html": t(`<!doctype html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>Acme</title></head>
  <body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>
</html>
`),
  "src/main.tsx": t(`import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<App />);
`),
  "src/App.tsx": t(`import { useInvoices } from "./lib/api";
import { InvoiceTable } from "./components/InvoiceTable";

export function App() {
  const { invoices, loading, error } = useInvoices();
  if (loading) return <p>Loading…</p>;
  if (error) return <p role="alert">{error}</p>;
  return (
    <main>
      <h1>Invoices</h1>
      <InvoiceTable invoices={invoices} onOpen={(id) => console.log(id)} />
    </main>
  );
}
`),
  "src/components/InvoiceTable.tsx": t(invoiceTable),
  "src/components/Button.tsx": t(`import type { ButtonHTMLAttributes } from "react";

export function Button(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...props} className={"btn " + (props.className ?? "")} />;
}
`),
  "src/lib/api.ts": t(`import { useEffect, useState } from "react";

export interface Invoice {
  id: string;
  customer: string;
  amount: number;
  currency: string;
  issuedAt: number;
}

export function useInvoices() {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/invoices")
      .then((r) => r.json())
      .then(setInvoices)
      .catch(() => setError("Could not load invoices."))
      .finally(() => setLoading(false));
  }, []);
  return { invoices, loading, error };
}
`),
  "src/lib/format.ts": t(`export function formatMoney(amount: number, currency: string): string {
  return new Intl.NumberFormat("en", { style: "currency", currency }).format(amount / 100);
}

export function formatDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
`),
  "src/styles.css": t(`body { font-family: system-ui, sans-serif; margin: 0; }
.invoices { width: 100%; border-collapse: collapse; }
.invoices th, .invoices td { padding: 8px; border-bottom: 1px solid #eee; }
`),
  "tests/format.test.ts": t(`import { expect, test } from "vitest";
import { formatDate, formatMoney } from "../src/lib/format";

test("money", () => expect(formatMoney(1234, "USD")).toBe("$12.34"));
test("date", () => expect(formatDate(0)).toBe("1970-01-01"));
`),
  "public/logo.png": { kind: "image", base64: LOGO_PNG, mime: "image/png" },
  "public/favicon.ico": { kind: "binary", size: 4286 },
  "public/logo.svg": t(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <rect x="4" y="4" width="56" height="56" rx="12" fill="#4f46e5"/>
  <path d="M20 44V20h14a8 8 0 0 1 0 16H26" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/>
</svg>
`),
  // Larger than what `files.read` sends (2 MB): the viewer shows the start and says it is cut.
  "public/requests.log": t(bigLog()),
};

/** About 2.3 MB of request log lines. Built once. */
function bigLog(): string {
  const lines: string[] = [];
  for (let i = 0; i < 30_000; i++) {
    lines.push(`2026-12-0${1 + (i % 9)}T10:${String(i % 60).padStart(2, "0")}:00Z GET /api/v1/records?page=${i % 500} 200 ${(i * 7) % 900}ms ua=client/1.0 trace=${(i * 2654435761 % 4294967296).toString(16).padStart(8, "0")}`);
  }
  return lines.join("\n") + "\n";
}

/** acme-web: committed files, what is staged, and what is on disk (a little work in progress). */
export function acmeFiles() {
  const head = acmeHead;
  const index: Record<string, VFile> = { ...head, "README.md": t(readme + "\n## Deploying\n\nPush to `main`; CI deploys to staging.\n") };
  const files: Record<string, VFile> = {
    ...index,
    "src/components/InvoiceTable.tsx": t(invoiceTableWorking),
    "src/lib/pagination.ts": t(`export function paginate<T>(rows: T[], page: number, size: number): T[] {
  return rows.slice(page * size, page * size + size);
}
`),
    "node_modules/react/package.json": t(`{ "name": "react", "version": "19.0.0" }\n`),
    "node_modules/react/index.js": t(`module.exports = require("./cjs/react.production.js");\n`),
  };
  return { head, index, files };
}

export function billingFiles(): Record<string, VFile> {
  return {
    ".gitignore": t("target\n"),
    "Cargo.toml": t(`[package]
name = "billing-service"
version = "0.9.2"
edition = "2021"

[dependencies]
axum = "0.7"
tokio = { version = "1", features = ["full"] }
sqlx = { version = "0.8", features = ["postgres", "runtime-tokio"] }
serde = { version = "1", features = ["derive"] }
`),
    "README.md": t(`# billing-service

Issues invoices and takes payments. Talks to Postgres and to the payment provider's webhooks.

Run it with \`cargo run\`; it listens on port 8080.
`),
    "src/main.rs": t(`mod db;
mod invoice;
mod webhooks;

use axum::{routing::get, Router};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let pool = db::connect().await?;
    let app = Router::new()
        .route("/invoices", get(invoice::list))
        .route("/webhooks/payments", axum::routing::post(webhooks::receive))
        .with_state(pool);
    let listener = tokio::net::TcpListener::bind("0.0.0.0:8080").await?;
    axum::serve(listener, app).await?;
    Ok(())
}
`),
    "src/invoice.rs": t(`use serde::Serialize;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Invoice {
    pub id: i64,
    pub customer: String,
    pub amount_cents: i64,
    pub currency: String,
}

pub async fn list(
    axum::extract::State(pool): axum::extract::State<sqlx::PgPool>,
) -> axum::Json<Vec<Invoice>> {
    let rows = sqlx::query_as::<_, Invoice>("select * from invoices order by id desc limit 100")
        .fetch_all(&pool)
        .await
        .unwrap_or_default();
    axum::Json(rows)
}
`),
    "src/webhooks.rs": t(`pub async fn receive(body: String) -> &'static str {
    tracing::info!(len = body.len(), "payment webhook");
    "ok"
}
`),
    "src/db.rs": t(`pub async fn connect() -> anyhow::Result<sqlx::PgPool> {
    let url = std::env::var("DATABASE_URL")?;
    Ok(sqlx::PgPool::connect(&url).await?)
}
`),
    "migrations/001_init.sql": t(`create table invoices (
  id bigserial primary key,
  customer text not null,
  amount_cents bigint not null,
  currency text not null default 'USD',
  issued_at timestamptz not null default now()
);
`),
    "target/debug/billing-service": { kind: "binary", size: 18_204_112 },
  };
}

export function notesFiles(): Record<string, VFile> {
  return {
    "README.md": t("# Notes\n\nPlain markdown notes. Not a git repository.\n"),
    "ideas.md": t("# Ideas\n\n- A weekly digest of open invoices\n- Dark mode for the dashboard\n- Export to CSV\n"),
    "todo.md": t("# To do\n\n- [x] Send the Q3 report\n- [ ] Renew the domain\n- [ ] Book the team offsite\n"),
    "journal/2026-12-01.md": t("# Monday\n\nShipped the invoice filters. Customers asked for pagination next.\n"),
    "journal/2026-12-08.md": t("# Monday\n\nFlaky date test again. Probably a timezone.\n"),
  };
}
