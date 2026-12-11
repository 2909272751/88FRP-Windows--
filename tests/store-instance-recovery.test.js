const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Store } = require("../src/core/store");

const INSTANCE_ID = "c540a54f-21d5-4a8b-8a2d-db8cca5fb728";

function sampleInstance(overrides = {}) {
  return {
    id: INSTANCE_ID,
    name: "测试实例",
    remoteUrl: "https://auth.88frp.com/config?secret={{secret}}",
    secretKey: "test-secret-key",
    autoSyncEnabled: false,
    autoStartEnabled: true,
    createdAt: "2026-07-08T01:01:38.000Z",
    updatedAt: "2026-12-11T06:25:23.000Z",
    ...overrides,
  };
}

async function withTempStore(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "88frp-instance-recovery-"));
  try {
    await run(root, new Store({ dataDir: root }));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("单对象 instances.json 自动规范为数组并保留实例", async () => {
  await withTempStore(async (root, store) => {
    const file = path.join(root, "instances.json");
    await fs.writeFile(file, JSON.stringify(sampleInstance(), null, 2), "utf8");

    await store.initialize();

    const data = JSON.parse(await fs.readFile(file, "utf8"));
    assert.ok(Array.isArray(data));
    assert.deepEqual(data, [sampleInstance()]);
    const list = await store.listInstances();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, INSTANCE_ID);
    assert.equal(list[0].secretKey, "test-secret-key");

    const second = await store.createInstance({ name: "第二个", secretKey: "second-secret" });
    assert.equal(second.name, "第二个");
    assert.equal((await store.listInstances()).length, 2);
  });
});

test("语法损坏时从 .previous 备份恢复而不是返回空列表", async () => {
  await withTempStore(async (root, store) => {
    const file = path.join(root, "instances.json");
    await fs.writeFile(file, '{"id":', "utf8");
    await fs.writeFile(`${file}.previous`, JSON.stringify([sampleInstance()], null, 2), "utf8");

    await store.initialize();

    const data = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(data.length, 1);
    assert.equal(data[0].secretKey, "test-secret-key");
    assert.equal((await store.listInstances()).length, 1);
    const names = await fs.readdir(root);
    assert.ok(names.some((name) => name.startsWith("instances.json.corrupt-")));
  });
});

test("没有有效备份时中止加载并保留损坏文件", async () => {
  await withTempStore(async (root, store) => {
    const file = path.join(root, "instances.json");
    await fs.writeFile(file, '{"id":', "utf8");
    await fs.writeFile(`${file}.previous`, "[]", "utf8");

    await assert.rejects(
      store.initialize(),
      /instances\.json 已损坏.*没有可用的非空备份/
    );
    assert.equal(await fs.readFile(file, "utf8"), '{"id":');
  });
});

test("兼容 instances 包装结构和带时间戳的备份", async () => {
  await withTempStore(async (root, store) => {
    const file = path.join(root, "instances.json");
    await fs.writeFile(
      file,
      JSON.stringify({ instances: [sampleInstance({ id: "wrapped-id" })] }, null, 2),
      "utf8"
    );

    await store.initialize();

    const data = JSON.parse(await fs.readFile(file, "utf8"));
    assert.ok(Array.isArray(data));
    assert.equal(data[0].id, "wrapped-id");
  });

  await withTempStore(async (root, store) => {
    const file = path.join(root, "instances.json");
    await fs.writeFile(file, "not json", "utf8");
    await fs.writeFile(
      `${file}.bak-20261211-000000`,
      JSON.stringify([sampleInstance({ id: "timed-backup-id" })], null, 2),
      "utf8"
    );

    await store.initialize();

    const data = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(data.length, 1);
    assert.equal(data[0].id, "timed-backup-id");
  });
});
