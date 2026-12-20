import { readFile } from "node:fs/promises"
import type {
    ContractOperation,
    ContractRequest,
    JsonObject,
    OpenApiContract,
    OpenApiDocument,
    ResponseValidationInput,
    ResponseValidationResult,
} from "@interfaces/openapi.js"
import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js"
import type { FastifyInstance } from "fastify"
import { expect } from "vitest"
import { parse } from "yaml"

const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "options", "head"]

export async function loadOpenApi(specPath = "openapi/catalog.yaml"): Promise<OpenApiDocument> {
    return parse(await readFile(specPath, "utf8")) as OpenApiDocument
}

export function listOperations(spec: OpenApiDocument): ContractOperation[] {
    const operations: ContractOperation[] = []
    for (const [path, pathItem] of Object.entries(spec.paths)) {
        for (const [method, operation] of Object.entries(pathItem)) {
            if (!HTTP_METHODS.includes(method)) continue
            const typed = operation as JsonObject
            operations.push({
                operationId: String(typed.operationId ?? ""),
                method: method.toUpperCase(),
                path,
                operation: typed,
            })
        }
    }
    return operations
}

function resolvePointer(spec: OpenApiDocument, pointer: string): unknown {
    if (!pointer.startsWith("#/"))
        throw new Error(`Only local $ref pointers are supported: ${pointer}`)
    return pointer
        .slice(2)
        .split("/")
        .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
        .reduce<unknown>((current, key) => {
            if (!current || typeof current !== "object") {
                throw new Error(`Unable to resolve $ref: ${pointer}`)
            }
            return (current as JsonObject)[key]
        }, spec)
}

function resolveRefs(spec: OpenApiDocument, node: unknown): unknown {
    if (Array.isArray(node)) return node.map((item) => resolveRefs(spec, item))
    if (!node || typeof node !== "object") return node

    const object = node as JsonObject
    if (typeof object.$ref === "string") {
        const resolved = resolveRefs(spec, resolvePointer(spec, object.$ref))
        const siblings = Object.fromEntries(
            Object.entries(object).filter(([key]) => key !== "$ref"),
        )
        if (Object.keys(siblings).length === 0) return resolved
        return { ...(resolved as JsonObject), ...(resolveRefs(spec, siblings) as JsonObject) }
    }

    return Object.fromEntries(
        Object.entries(object).map(([key, value]) => [key, resolveRefs(spec, value)]),
    )
}

function normalizeUrl(url: string): string {
    return url.split("?")[0].replace(/\/+$/, "") || "/"
}

function pathMatches(template: string, url: string): boolean {
    const templateParts = normalizeUrl(template).split("/")
    const urlParts = normalizeUrl(url).split("/")
    if (templateParts.length !== urlParts.length) return false
    return templateParts.every((part, index) => {
        if (/^\{[^}]+\}$/.test(part)) return urlParts[index].length > 0
        return part === urlParts[index]
    })
}

function findOperation(spec: OpenApiDocument, method: string, url: string) {
    const operations = listOperations(spec)
    const match = operations.find(
        (candidate) =>
            candidate.method === method.toUpperCase() && pathMatches(candidate.path, url),
    )
    if (!match) {
        throw new Error(`No OpenAPI operation for ${method.toUpperCase()} ${url}`)
    }
    return match
}

function formatAjvErrors(errors: ErrorObject[] | null | undefined): string[] {
    return (errors ?? []).map((error) => {
        const location = error.instancePath || "/"
        const detail =
            error.keyword === "additionalProperties"
                ? `unexpected property ${String((error.params as { additionalProperty?: string }).additionalProperty)}`
                : (error.message ?? error.keyword)
        return `${location} ${detail}`
    })
}

export function createOpenApiContract(spec: OpenApiDocument): OpenApiContract {
    const ajv = new Ajv2020({ allErrors: true, strict: false })
    const validators = new Map<string, ReturnType<typeof ajv.compile>>()

    function compile(key: string, schema: unknown) {
        const cached = validators.get(key)
        if (cached) return cached
        const validate = ajv.compile(resolveRefs(spec, schema) as object)
        validators.set(key, validate)
        return validate
    }

    function validateRequest(operationId: string, body: unknown): string[] {
        const operation = listOperations(spec).find((item) => item.operationId === operationId)
        if (!operation) throw new Error(`Unknown operationId: ${operationId}`)
        const requestBody = resolveRefs(spec, operation.operation.requestBody) as
            | { content?: Record<string, { schema?: unknown }> }
            | undefined
        const schema =
            requestBody?.content?.["application/json"]?.schema ??
            requestBody?.content?.["*/*"]?.schema
        if (!schema) throw new Error(`Operation ${operationId} has no JSON request schema`)
        const validate = compile(`request:${operationId}`, schema)
        return validate(body) ? [] : formatAjvErrors(validate.errors)
    }

    function validateResponse(input: ResponseValidationInput): ResponseValidationResult {
        const operation = findOperation(spec, input.method, input.url)
        const responses = resolveRefs(spec, operation.operation.responses) as Record<
            string,
            JsonObject
        >
        const response = responses[String(input.statusCode)]
        if (!response) {
            throw new Error(
                `Undocumented status ${input.statusCode} for ${operation.method} ${operation.path} (${operation.operationId})`,
            )
        }

        const contentType = (input.contentType ?? "application/json").split(";")[0].trim()
        const content = response.content as Record<string, { schema?: unknown }> | undefined
        if (!content) {
            return { valid: true, errors: [], operationId: operation.operationId }
        }

        const mediaType =
            content[contentType] ?? content[`${contentType.split("/")[0]}/*`] ?? content["*/*"]
        if (!mediaType?.schema) {
            throw new Error(
                `No response schema for ${contentType} on ${operation.method} ${operation.path} status ${input.statusCode}`,
            )
        }
        if (contentType === "application/json" && typeof input.body === "string") {
            throw new Error(`Expected a parsed JSON body for ${operation.method} ${operation.path}`)
        }

        const validate = compile(
            `response:${operation.operationId}:${input.statusCode}`,
            mediaType.schema,
        )
        const valid = validate(input.body) === true
        return {
            valid,
            errors: valid ? [] : formatAjvErrors(validate.errors),
            operationId: operation.operationId,
        }
    }

    return { validateRequest, validateResponse, operations: () => listOperations(spec) }
}

export function registeredRoutes(app: FastifyInstance): Array<{ method: string; url: string }> {
    const lines = app.printRoutes({ commonPrefix: false }).split("\n")
    const stack: string[] = []
    const routes: Array<{ method: string; url: string }> = []

    for (const line of lines) {
        if (!line.trim()) continue
        const match = line.match(/^((?:│ {3}| {4})*)(?:├── |└── )(.*)$/)
        if (!match) throw new Error(`Unexpected route tree line: ${line}`)
        const depth = match[1].length / 4
        const rest = match[2]
        const parsed = rest.match(/^(.*?)(?: \(([^)]+)\))?$/)
        if (!parsed) throw new Error(`Unexpected route tree entry: ${line}`)
        const [, segment, methodList] = parsed

        stack.length = depth
        stack.push(segment)

        if (!methodList) continue
        const url = stack.join("")
        for (const method of methodList.split(",").map((item) => item.trim().toLowerCase())) {
            routes.push({ method, url })
        }
    }

    return routes
}

export function openApiPath(url: string): string {
    return url.replace(/:([A-Za-z0-9_]+)/g, "{$1}")
}

export async function injectAndValidate(
    app: FastifyInstance,
    contract: OpenApiContract,
    request: ContractRequest,
    expectedStatus: number,
) {
    const response = await app.inject(request)
    const result = contract.validateResponse({
        method: request.method,
        url: request.url,
        statusCode: response.statusCode,
        body: response.json(),
        contentType: response.headers["content-type"],
    })
    expect(response.statusCode, `${request.method} ${request.url} status`).toBe(expectedStatus)
    expect(
        result.errors,
        `${request.method} ${request.url} -> ${response.statusCode} violates ${result.operationId}`,
    ).toEqual([])
    expect(result.valid).toBe(true)
    return response
}
