export type JsonObject = Record<string, unknown>

export type OpenApiDocument = {
    openapi: string
    info: { title: string; version: string }
    paths: Record<string, Record<string, unknown>>
    components?: {
        schemas?: Record<string, JsonObject>
        responses?: Record<string, JsonObject>
    }
}

export type ContractOperation = {
    operationId: string
    method: string
    path: string
    operation: JsonObject
}

export type ResponseValidationInput = {
    method: string
    url: string
    statusCode: number
    body: unknown
    contentType?: string
}

export type ResponseValidationResult = {
    valid: boolean
    errors: string[]
    operationId: string
}

export type ContractRequest = {
    method: "GET" | "POST"
    url: string
    headers?: Record<string, string>
    payload?: object
}

export type OpenApiContract = {
    validateRequest: (operationId: string, body: unknown) => string[]
    validateResponse: (input: ResponseValidationInput) => ResponseValidationResult
    operations: () => ContractOperation[]
}
