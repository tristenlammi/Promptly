export const SAMPLE_CODE = `import { useState } from "react";

export function InvoiceTable({ invoices }: { invoices: Invoice[] }) {
  const [page, setPage] = useState(0);
  const rows = invoices.slice(page * 20, page * 20 + 20);
  // Totals are in cents.
  return <Table rows={rows} onNext={() => setPage((p) => p + 1)} />;
}
`;

export const SAMPLE_PATCH = `--- a/src/InvoiceTable.tsx
+++ b/src/InvoiceTable.tsx
@@ -1,7 +1,9 @@
 import { useState } from "react";
+import { paginate } from "./lib/pagination";

 export function InvoiceTable({ invoices }: { invoices: Invoice[] }) {
   const [page, setPage] = useState(0);
-  const rows = invoices.slice(page * 20, page * 20 + 20);
+  const rows = paginate(invoices, page, PAGE_SIZE);
+  const pages = Math.ceil(invoices.length / PAGE_SIZE);
   // Totals are in cents.
-  return <Table rows={rows} onNext={() => setPage((p) => p + 1)} />;
+  return <Table rows={rows} page={page} pages={pages} onPage={setPage} />;
 }
`;

export const SAMPLE_MARKDOWN = `## Pagination is in

I added a \`paginate\` helper and wired it into **InvoiceTable**. Three things changed:

1. \`src/lib/pagination.ts\` is new.
2. The table takes \`page\` and \`pages\`.
3. Tests cover the last page.

| File | + | − |
|---|---:|---:|
| src/lib/pagination.ts | 18 | 0 |
| src/InvoiceTable.tsx | 4 | 2 |

- [x] Write the helper
- [ ] Add keyboard paging

> The page size is 20; say if you want it in settings.

\`\`\`ts
export function paginate<T>(items: T[], page: number, size: number): T[] {
  return items.slice(page * size, page * size + size);
}
\`\`\`

See [the docs](https://example.com/docs). Raw <b>HTML</b> stays text.
`;
