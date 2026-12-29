import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../bin/laracap.js", import.meta.url));

test("the CLI fails rejected uploads, retains the ZIP and succeeds on retry", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "laracap-test-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const source = join(cwd, "public");
  const archive = join(cwd, "bundle.zip");
  await mkdir(source);
  await writeFile(join(source, "index.html"), "<!doctype html><title>Bundle</title>");

  const uploads = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    uploads.push({ url: request.url, method: request.method, body: Buffer.concat(chunks).toString() });

    response.setHeader("Content-Type", "application/json");
    if (uploads.length === 1) {
      response.writeHead(403).end(JSON.stringify({
        message: "You have reached the maximum number of bundles for this application",
      }));
    } else {
      response.end(JSON.stringify({ id: 42 }));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());

  const args = [cli, "apps:bundles:create", "--server", `http://127.0.0.1:${server.address().port}`,
    "--app-id", "1", "--token", "local-test-token", "--channel", "production"];
  const run = (directory) => exec(process.execPath, [...args, "--path", directory], { cwd, timeout: 10000 });

  await assert.rejects(run(join(cwd, "missing")), { code: 1 });
  assert.equal(uploads.length, 0);

  await assert.rejects(run(source), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /maximum number of bundles/);
    assert.match(error.stderr, /Zip file retained at:/);
    return true;
  });
  assert.equal((await readFile(archive)).subarray(0, 2).toString(), "PK");
  assert.equal(uploads.length, 1);

  const { stderr } = await run(source);
  assert.match(stderr, /Bundle uploaded successfully/);
  await assert.rejects(readFile(archive), { code: "ENOENT" });
  assert.equal(uploads.length, 2);
  assert.equal(uploads[1].method, "POST");
  assert.equal(uploads[1].url, "/api/bundles");
  assert.match(uploads[1].body, /name="channel"\r\n\r\nproduction/);
});
