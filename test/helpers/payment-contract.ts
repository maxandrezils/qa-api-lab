import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js"

export const PAYMENT_AUTHORIZE_PATH = "/payments/authorize"

export const authorizeRequestSchema = {
    type: "object",
    additionalProperties: false,
    required: ["amount", "customerId"],
    properties: {
        amount: {
            type: "number",
            exclusiveMinimum: 0,
        },
        customerId: {
            type: "string",
            pattern: "^cust-[A-Za-z0-9-]+$",
        },
    },
}

export const authorizeResponseSchema = {
    type: "object",
    additionalProperties: false,
    required: ["authorized", "authorizationId"],
    properties: {
        authorized: {
            type: "boolean",
        },
        authorizationId: {
            type: "string",
            minLength: 1,
        },
    },
}

const ajv = new Ajv2020({ allErrors: true, strict: false })
const validateRequestSchema = ajv.compile(authorizeRequestSchema)
const validateResponseSchema = ajv.compile(authorizeResponseSchema)

function formatErrors(errors: ErrorObject[] | null | undefined): string[] {
    return (errors ?? []).map((error) => {
        const location = error.instancePath || "/"
        return `${location} ${error.message ?? error.keyword}`
    })
}

export function validateAuthorizeRequest(value: unknown): string[] {
    return validateRequestSchema(value) ? [] : formatErrors(validateRequestSchema.errors)
}

export function validateAuthorizeResponse(value: unknown): string[] {
    return validateResponseSchema(value) ? [] : formatErrors(validateResponseSchema.errors)
}

export function buildAuthorizeResponse(authorized: boolean) {
    return {
        authorized,
        authorizationId: authorized ? "test-auth" : "declined-auth",
    }
}
