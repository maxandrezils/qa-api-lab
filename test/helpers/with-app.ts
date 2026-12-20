import { recordRouteCoverage } from "@helpers/route-coverage.js"
import type { FastifyInstance } from "fastify"
import { type BuildAppOptions, buildApp } from "../../src/app.js"

export async function withApp<T>(
    options: BuildAppOptions,
    run: (app: FastifyInstance) => Promise<T>,
): Promise<T> {
    const app = await buildApp({ onResponse: recordRouteCoverage, ...options })
    await app.ready()
    try {
        return await run(app)
    } finally {
        await app.close()
    }
}
