/**
 * The Vite dev server's port in development. ./dev.sh sets SPLIT_DEV_PORT when 5175 is taken;
 * vite.config.ts reads the same variable, so the windows, redirects and CSP follow the server.
 */
export const DEV_SERVER_PORT = Number(process.env.SPLIT_DEV_PORT) || 5175;
