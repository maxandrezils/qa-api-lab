import { mkdir, readFile, writeFile } from "node:fs/promises"
import { parse } from "yaml"

const SPEC_PATH = "openapi/catalog.yaml"
const ROUTE_COVERAGE_PATH = "artifacts/route-coverage.json"
const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "options", "head"]

type OpenApiSpec = {
    paths?: Record<string, Record<string, unknown>>
}

type RouteCoverage = {
    recordedAt?: string
    operations?: Array<{ method: string; route: string; statuses?: number[] }>
}

type ReportOperation = {
    operationId: string
    method: string
    path: string
    covered: boolean
    testedStatuses: number[]
}

const spec = parse(await readFile(SPEC_PATH, "utf8")) as OpenApiSpec

let coverage: RouteCoverage
try {
    coverage = JSON.parse(await readFile(ROUTE_COVERAGE_PATH, "utf8")) as RouteCoverage
} catch {
    throw new Error(
        `No route coverage data at ${ROUTE_COVERAGE_PATH}. Run the test suite first (pnpm test or pnpm run test:coverage), then rerun pnpm run report.`,
    )
}

const recorded = new Map<string, Set<number>>()
for (const operation of coverage.operations ?? []) {
    const key = `${operation.method.toUpperCase()} ${operation.route}`
    const statuses = recorded.get(key) ?? new Set<number>()
    for (const status of operation.statuses ?? []) statuses.add(status)
    recorded.set(key, statuses)
}

function toFastifyRoute(openApiPath: string): string {
    return openApiPath.replace(/\{([^}]+)\}/g, ":$1")
}

const operations: ReportOperation[] = []
for (const [path, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const [method, operation] of Object.entries(pathItem)) {
        if (!HTTP_METHODS.includes(method)) continue
        const operationId = String((operation as { operationId?: unknown }).operationId ?? "")
        const key = `${method.toUpperCase()} ${toFastifyRoute(path)}`
        const statuses = recorded.get(key)
        operations.push({
            operationId,
            method: method.toUpperCase(),
            path,
            covered: Boolean(statuses && statuses.size > 0),
            testedStatuses: statuses ? [...statuses].sort((a, b) => a - b) : [],
        })
    }
}

if (operations.length === 0) {
    throw new Error(`${SPEC_PATH} defines no operations to report on.`)
}

const covered = operations.filter((operation) => operation.covered).length
const uncovered = operations.filter((operation) => !operation.covered)
const percentage = Math.round((covered / operations.length) * 100)
const report = {
    spec: SPEC_PATH,
    routeCoverage: ROUTE_COVERAGE_PATH,
    recordedAt: coverage.recordedAt ?? null,
    operations,
    summary: {
        total: operations.length,
        covered,
        uncovered: uncovered.length,
        percentage,
    },
}

await mkdir("artifacts", { recursive: true })
await writeFile("artifacts/api-coverage.json", `${JSON.stringify(report, null, 2)}\n`)

const rows = operations
    .map((operation) => {
        const statuses =
            operation.testedStatuses.length > 0 ? operation.testedStatuses.join(", ") : "none"
        return `
  <tr>
    <td><code>${operation.method} ${operation.path}</code></td>
    <td>${operation.operationId}</td>
    <td>${statuses}</td>
    <td><span class="${operation.covered ? "covered" : "uncovered"}">${operation.covered ? "Covered" : "Uncovered"}</span></td>
  </tr>`
    })
    .join("")

await writeFile(
    "artifacts/api-coverage.html",
    `<!doctype html>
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
    .uncovered { color: #a50e0e; background: #fce8e6; padding: 4px 8px; border-radius: 999px; }
  </style>
</head>
<body>
  <h1>API Coverage Report</h1>
  <p class="summary">${percentage}% (${covered}/${operations.length} operations)</p>
  <p>Derived from requests recorded during the test run (${coverage.recordedAt ?? "unknown time"}).</p>
  <table>
    <thead><tr><th>Endpoint</th><th>Operation</th><th>Tested statuses</th><th>Status</th></tr></thead>
    <tbody>${rows}
    </tbody>
  </table>
</body>
</html>
`,
)

console.log(`API coverage: ${percentage}% (${covered}/${operations.length} operations)`)
if (uncovered.length > 0) {
    throw new Error(
        `API coverage report found uncovered operations: ${uncovered.map((item) => `${item.operationId} (${item.method} ${item.path})`).join(", ")}`,
    )
}
