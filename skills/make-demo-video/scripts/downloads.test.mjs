import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { run } from "./downloads.mjs";
import { untar } from "./word-timing.mjs";

test("run：參數有空白、中文時照原樣傳給指令，不會被切開", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mdv 下載 "));
  try {
    const file = path.join(dir, "a b.txt");
    await run(process.execPath, ["-e", "require('fs').writeFileSync(process.argv[1], process.argv.slice(2).join('|'))", file, "使用者 一", "x&y"]);
    assert.equal(await readFile(file, "utf8"), "使用者 一|x&y");
    await assert.rejects(run(process.execPath, ["-e", "process.exit(3)"]), /結束碼 3/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// x/model.txt（內容「模型」）與 x/skip.txt
const ARCHIVE = "QlpoOTFBWSZTWcRGnh8AAMV78dGAQIBAAf+AAwFv795ABAgAESRAA4AAiDAAuaw0oNAAmAABMAEbQjShNqepkwIwJgAJgECKkJlHkjNCYamQzEyamAipqbSin2Mb/YYRJOCObRpmBufVlQIIQHI0MGZIoyJp1EdYXYNBOCGIdTB27d0biGDK7oyBGDMGoPKwmbBhoLvPhBJCFyQCSoFVR2QYlJYJJGT0mkCca2obG/g2fbE3trY3t/LkGR44MvvQyakYrQuCZD5bFn0eMc9HN55SigDnMFkwB6LuSKcKEhiI08Pg";
// Windows 上從 PowerShell 跑用的是系統內建的 tar，從 Git Bash 跑用的是 GNU tar：兩個都要解得開
const PATHS = process.platform === "win32"
  ? { "內建的 tar": path.join(process.env.SystemRoot, "System32"), "Git Bash 的 tar": "C:\\Program Files\\Git\\usr\\bin" }
  : { tar: "" };
for (const [name, first] of Object.entries(PATHS)) {
  test(`untar：路徑有空白、中文、# 也解得開，只解要的檔案（${name}）`, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mdv 解壓 #1 "));
    const before = process.env.PATH;
    try {
      if (first) process.env.PATH = first + path.delimiter + before;
      const archive = path.join(dir, "a.tar.bz2.part"), out = path.join(dir, "unpack.part");
      await mkdir(out);
      await writeFile(archive, Buffer.from(ARCHIVE, "base64"));
      await untar(archive, out, ["x/model.txt"]);
      assert.equal(await readFile(path.join(out, "x", "model.txt"), "utf8"), "模型");
      assert.deepEqual(await readdir(path.join(out, "x")), ["model.txt"]);
    } finally {
      process.env.PATH = before;
      await rm(dir, { recursive: true, force: true });
    }
  });
}
