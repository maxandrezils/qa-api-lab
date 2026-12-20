import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

export default defineConfig({
    resolve: {
        alias: {
            "@helpers": fileURLToPath(new URL("./test/helpers", import.meta.url)),
            "@interfaces": fileURLToPath(new URL("./test/interfaces", import.meta.url)),
        },
    },
})
