/** Runs before each test file (`rstest.config.ts`), so before `browser-session.ts` reads its DevTools port as it loads. */
import { claimPort } from "./test-port.ts";

process.env.A11Y_CDP_PORT = String(await claimPort());
