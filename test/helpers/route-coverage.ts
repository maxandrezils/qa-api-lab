import { mkdir, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import type { FastifyReply, FastifyRequest } from "fastify"

export type RecordedOperation = {
    method: string
    route: string
    statuses: number[]
}

const operations = new Map<string, { method: string; route: string; statuses: Set<number> }>()

export function resetRouteCoverage(): void {
    operations.clear()
}

export function recordRouteCoverage(request: FastifyRequest, reply: FastifyReply): void {
    const route = request.routeOptions?.url
    if (!route) return
    const method = request.method.toUpperCase()
    const key = `${method} ${route}`
    const existing = operations.get(key) ?? { method, route, statuses: new Set<number>() }
    existing.statuses.add(reply.statusCode)
    operations.set(key, existing)
}

export function recordedOperations(): RecordedOperation[] {
    return [...operations.values()]
        .map((operation) => ({
            method: operation.method,
            route: operation.route,
            statuses: [...operation.statuses].sort((a, b) => a - b),
        }))
        .sort((a, b) => `${a.method} ${a.route}`.localeCompare(`${b.method} ${b.route}`))
}

export async function writeRouteCoverage(
    outputPath = "artifacts/route-coverage.json",
): Promise<void> {
    await mkdir(dirname(outputPath), { recursive: true })
    const payload = {
        spec: "openapi/catalog.yaml",
        recordedAt: new Date().toISOString(),
        operations: recordedOperations(),
    }
    await writeFile(outputPath, `${JSON.stringify(payload, null, 2)}\n`)
}
