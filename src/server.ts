import { buildApp } from "./app.js"

const port = Number(process.env.PORT ?? 3000)
const app = await buildApp({ paymentUrl: process.env.PAYMENT_URL })

try {
    await app.listen({ port, host: "0.0.0.0" })
    console.log(`Catalog API listening on http://localhost:${port}`)
} catch (error) {
    app.log.error(error)
    process.exit(1)
}
