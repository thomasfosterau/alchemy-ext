import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { Credentials } from "@distilled.cloud/npm/Credentials";
import * as Publish from "@distilled.cloud/npm/publish";
import * as Effect from "effect/Effect";
import { withOtp } from "./Otp.ts";

/** Version of the placeholder published to create a package. */
export const INITIAL_VERSION = "0.0.0";

const BLOCK = 512;

/** One regular file as ustar blocks: a header, then the padded contents. */
const tarEntry = (path: string, contents: string) => {
  const data = Buffer.from(contents);
  const header = Buffer.alloc(BLOCK);
  const octal = (value: number, width: number) => `${value.toString(8).padStart(width - 1, "0")}\0`;
  header.write(path, 0, 100);
  header.write(octal(0o644, 8), 100);
  header.write(octal(0, 8), 108); // uid
  header.write(octal(0, 8), 116); // gid
  header.write(octal(data.length, 12), 124);
  header.write(octal(0, 12), 136); // mtime: fixed, so the tarball is reproducible
  header.write(" ".repeat(8), 148); // the checksum counts its own field as spaces
  header.write("0", 156); // regular file
  header.write("ustar\x0000", 257);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148);
  return Buffer.concat([header, data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK)]);
};

/** An npm tarball: `files` under `package/`, gzipped. */
const pack = (files: Record<string, string>) =>
  gzipSync(
    Buffer.concat([
      ...Object.entries(files).map(([path, contents]) => tarEntry(`package/${path}`, contents)),
      Buffer.alloc(BLOCK * 2), // end of archive
    ]),
  );

/**
 * Create a package by publishing an empty {@link INITIAL_VERSION} of it, in
 * the shape `npm publish` sends. Call it only for a name the registry doesn't
 * know: on an existing package it would move `latest` to the placeholder.
 */
export const publishInitialRelease = (pkg: string, access: "public" | "private") =>
  Effect.gen(function* () {
    const { registryUrl } = yield* yield* Credentials;
    const manifest = {
      name: pkg,
      version: INITIAL_VERSION,
      description: "Placeholder. The first release is on its way.",
    };
    const readme = `# ${pkg}\n\nAn empty placeholder that creates the package, so that its releases can be published with [trusted publishing](https://docs.npmjs.com/trusted-publishers).\n`;
    const tarball = pack({
      "package.json": `${JSON.stringify(manifest, null, 2)}\n`,
      "README.md": readme,
    });
    const file = `${pkg}-${INITIAL_VERSION}.tgz`;

    yield* Publish.publishPackage({
      escapedPackageName: pkg,
      _id: pkg,
      name: pkg,
      description: manifest.description,
      access: access === "public" ? "public" : "restricted",
      dist_tags: { latest: INITIAL_VERSION },
      versions: {
        [INITIAL_VERSION]: {
          ...manifest,
          _id: `${pkg}@${INITIAL_VERSION}`,
          readme,
          readmeFilename: "README.md",
          dist: {
            integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}`,
            shasum: createHash("sha1").update(tarball).digest("hex"),
            tarball: `${registryUrl.replace(/\/$/, "")}/${pkg}/-/${file}`,
          },
        },
      },
      _attachments: {
        [file]: {
          content_type: "application/octet-stream",
          data: tarball.toString("base64"),
          length: tarball.length,
        },
      },
    }).pipe(withOtp(`publish ${pkg}@${INITIAL_VERSION}`));
  });
