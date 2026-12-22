/** Long texts for the showcase thread. */

export const ORIENTATION_MD = `## How this project is put together

It is a small **React 19** app built with Vite. Data comes from one hook, and the table does the rest.

### The pieces

1. \`src/main.tsx\` mounts the app.
2. \`src/App.tsx\` loads invoices with \`useInvoices()\` and shows a loading or error state.
3. \`src/components/InvoiceTable.tsx\` sorts and renders the rows.
   - Sorting is local state; there is no pagination yet.
   - Clicking a row calls \`onOpen\`, which only logs for now.

| File | Lines | What it does |
|---|---:|---|
| \`src/App.tsx\` | 14 | Page shell, loading and error states |
| \`src/lib/api.ts\` | 25 | Fetches \`/api/invoices\` |
| \`src/lib/format.ts\` | 7 | Money and date formatting |
| \`src/components/InvoiceTable.tsx\` | 36 | The table |

The hook is the place to add paging, so the table stays dumb:

\`\`\`ts
export function useInvoices(page = 0, size = 50) {
  const [state, setState] = useState<Page<Invoice>>({ rows: [], total: 0 });
  useEffect(() => {
    fetch(\`/api/invoices?page=\${page}&size=\${size}\`)
      .then((r) => r.json() as Promise<Page<Invoice>>)
      .then(setState);
  }, [page, size]);
  return state;
}
\`\`\`

The API already answers in this shape:

\`\`\`json
{ "rows": [{ "id": "inv_104", "customer": "Globex", "amount": 125000 }], "total": 1312 }
\`\`\`

and the server side is a plain \`LIMIT\`/\`OFFSET\` in the billing service:

\`\`\`rust
let rows = sqlx::query_as::<_, Invoice>("select * from invoices order by id desc limit $1 offset $2")
    .bind(size)
    .bind(page * size)
    .fetch_all(&pool)
    .await?;
\`\`\`

To try it:

\`\`\`bash
npm install
npm run dev -- --port 5173
\`\`\`

> Note: the tests use the machine's time zone, which is why the date test is flaky. See the [Vitest docs on fake timers](https://vitest.dev/guide/mocking.html#timers).

- [x] Read the entry points
- [x] Found the data hook
- [ ] Add pagination
`;

export const SUMMARY_MD = `Done. **All 48 tests pass** and lint is clean.

What changed:

- \`src/lib/date.ts\` is new: \`formatDate\` now formats in UTC, so the test no longer depends on the time zone.
- \`src/utils/format.ts\` moved to \`src/lib/format.ts\` with the other helpers.
- \`src/legacy/oldTable.tsx\` was unused and is gone.
- \`InvoiceTable\` memoises its sorted rows.

One thing I did *not* do: the lint rule \`no-console\` still flags \`App.tsx\`; I left the \`console.log\` because you may want the click handler to open a drawer instead.`;

export const PLAN_MD = `# Plan: paginate the invoices table

## Goal
Show 50 invoices a page with next / previous controls, and keep the page in the URL.

## Steps
1. **API**: \`useInvoices(page, size)\` asks for \`?page=&size=\` and returns \`{ rows, total }\`.
2. **Table**: \`InvoiceTable\` takes \`rows\` as they come; sorting moves to the server.
3. **Controls**: a \`Pagination\` component under the table: *Previous*, *Page 3 of 27*, *Next*.
4. **URL**: read and write \`?page=\` with \`URLSearchParams\` so a reload keeps the page.
5. **Tests**: \`paginate()\` edge cases (empty, last page, size larger than rows) and one render test.

## Risks
- Sorting on the server changes the order people are used to; keep *newest first* as the default.
- The billing service has no index on \`issued_at\`: add one in a migration.
`;

/** About 200 lines of test-runner output. */
export function longTestOutput(): string {
  const lines: string[] = ["", " RUN  v2.1.8 /home/sam/code/acme-web", ""];
  const suites = ["format", "api", "InvoiceTable", "App", "pagination", "date", "Button", "router"];
  let n = 0;
  for (const suite of suites) {
    lines.push(` ✓ tests/${suite}.test.ts (${6 + (suite.length % 4)} tests) ${12 + suite.length * 3}ms`);
    for (let i = 0; i < 22; i++) {
      n += 1;
      lines.push(`   ✓ ${suite} › case ${i + 1}: ${["handles empty input", "keeps order", "formats cents", "rounds half up", "respects locale", "renders rows"][i % 6]} ${1 + (i % 5)}ms`);
    }
  }
  lines.push("", ` Test Files  ${suites.length} passed (${suites.length})`, `      Tests  ${n} passed (${n})`, "   Start at  10:42:07", "   Duration  2.31s (transform 312ms, setup 0ms, collect 1.02s, tests 640ms)", "");
  return lines.join("\n");
}

export const LINT_OUTPUT = `
/home/sam/code/acme-web/src/App.tsx
  11:51  error  Unexpected console statement  no-console

/home/sam/code/acme-web/src/lib/api.ts
  19:7  warning  Promise returned in function argument where a void return was expected  @typescript-eslint/no-misused-promises

✖ 2 problems (1 error, 1 warning)
`;
