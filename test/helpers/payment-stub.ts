import { createServer } from "node:http"
import {
    buildAuthorizeResponse,
    PAYMENT_AUTHORIZE_PATH,
    validateAuthorizeRequest,
} from "@helpers/payment-contract.js"
import type { PaymentStub } from "@interfaces/payment-stub.js"

export async function startPaymentStub(): Promise<PaymentStub> {
    const requests: unknown[] = []
    const server = createServer((request, response) => {
        let raw = ""
        request.on("data", (chunk) => {
            raw += chunk
        })
        request.on("end", () => {
            if (request.method === "POST" && request.url === PAYMENT_AUTHORIZE_PATH) {
                const payload = raw ? JSON.parse(raw) : {}
                requests.push(payload)
                if (validateAuthorizeRequest(payload).length > 0) {
                    response.writeHead(400, { "content-type": "application/json" })
                    response.end(JSON.stringify({ error: "INVALID_REQUEST" }))
                    return
                }
                const input = payload as { customerId: string }
                const authorized = !input.customerId.startsWith("cust-decline")
                response.writeHead(200, { "content-type": "application/json" })
                response.end(JSON.stringify(buildAuthorizeResponse(authorized)))
                return
            }
            response.writeHead(404, { "content-type": "application/json" })
            response.end(JSON.stringify({ error: "NOT_FOUND" }))
        })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const address = server.address()
    if (!address || typeof address === "string") {
        throw new Error("Payment mock did not bind to a TCP port")
    }
    const url = `http://127.0.0.1:${address.port}${PAYMENT_AUTHORIZE_PATH}`
    return {
        url,
        requests,
        reset: () => {
            requests.length = 0
        },
        postAuthorize: (body: unknown) =>
            fetch(url, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
            }),
        close: () =>
            new Promise<void>((resolve, reject) =>
                server.close((error) => (error ? reject(error) : resolve())),
            ),
    }
}
