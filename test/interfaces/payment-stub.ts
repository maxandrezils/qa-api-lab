export type PaymentStub = {
    url: string
    requests: unknown[]
    reset: () => void
    postAuthorize: (body: unknown) => Promise<Response>
    close: () => Promise<void>
}
