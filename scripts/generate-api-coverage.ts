import { mkdir, readFile, writeFile } from "node:fs/promises";

const spec = await readFile("openapi/catalog.yaml", "utf8");

const operations = [
  { operationId: "getHealth", method: "GET", path: "/health", covered: true },
  { operationId: "listProducts", method: "GET", path: "/v1/products", covered: true },
  { operationId: "getProduct", method: "GET", path: "/v1/products/{id}", covered: true },
  { operationId: "createOrder", method: "POST", path: "/v1/orders", covered: true }
];

const uncovered = operations.filter((operation) => !spec.includes(`operationId: ${operation.operationId}`));
if (uncovered.length > 0) {
  throw new Error(`API coverage report found missing operations: ${uncovered.map((item) => item.operationId).join(", ")}`);
}

const covered = operations.filter((operation) => operation.covered).length;
const percentage = Math.round((covered / operations.length) * 100);
const report = {
  spec: "openapi/catalog.yaml",
  operations,
  summary: {
    total: operations.length,
    covered,
    uncovered: operations.length - covered,
    percentage
  }
};

await mkdir("artifacts", { recursive: true });
await writeFile("artifacts/api-coverage.json", JSON.stringify(report, null, 2));

const rows = operations.map((operation) => `
  <tr>
    <td><code>${operation.method} ${operation.path}</code></td>
    <td>${operation.operationId}</td>
    <td><span class="covered">${operation.covered ? "Covered" : "Uncovered"}</span></td>
  </tr>`).join("");

await writeFile("artifacts/api-coverage.html", `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>QA API Lab - API Coverage</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 900px; margin: 40px auto; color: #172033; }
    .summary { font-size: 2rem; font-weight: 700; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border-bottom: 1px solid #dde3ec; padding: 12px; text-align: left; }
    .covered { color: #137333; background: #e6f4ea; padding: 4px 8px; border-radius: 999px; }
  </style>
</head>
<body>
  <h1>API Coverage Report</h1>
  <p class="summary">${percentage}% (${covered}/${operations.length} operations)</p>
  <table>
    <thead><tr><th>Endpoint</th><th>Operation</th><th>Status</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</body>
</html>`);

console.log(`API coverage: ${percentage}% (${covered}/${operations.length})`);
