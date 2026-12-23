import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { buffer } from "node:stream/consumers";

/**
 * Serves a fetch-style `handler` on a free local port: the stand-in APIs of
 * the packages' offline suites. The server never keeps the process alive.
 */
export const serve = async (
  handler: (request: Request) => Response | Promise<Response>,
): Promise<{ readonly port: number }> => {
  const server = createServer(async (incoming, outgoing) => {
    try {
      const { method = "GET", url = "/", headers } = incoming;
      const body = await buffer(incoming);
      const response = await handler(
        new Request(new URL(url, `http://${headers.host}`), {
          method,
          headers: Object.entries(headers).flatMap(([name, value]) =>
            [value ?? []].flat().map((item): [string, string] => [name, item]),
          ),
          ...(body.length > 0 && { body: new Uint8Array(body) }),
        }),
      );
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      // A bug in the stand-in, not one of its responses: show it.
      console.error(error);
      outgoing.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  server.unref();
  return { port: (server.address() as AddressInfo).port };
};
