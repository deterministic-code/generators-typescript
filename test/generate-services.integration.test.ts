import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { memoryReader } from "@deterministic-code/generators-common/deterministic-reader";
import type { GenerateEntry } from "@deterministic-code/generators-common/generate-entry";
import { generate } from "../src/generate-services.ts";

const TYPES = `types:
  - user:
      tags: [datasource_type, view_type]
      inherits: set
      fields:
        - email:
            type: string
            size: 256
        - role_id:
            type: integer
            references: role.id
  - role:
      tags: [datasource_type, view_type, readonly_lookup]
      inherits: set
      fields:
        - name:
            type: string
`;

const DATASOURCE = `includes:
  - types:
      filter: tag == "datasource_type"
types:
  - user:
      fields:
        - email:
            is_unique: true
  - role:
      fields:
        - name:
            is_unique: true
`;

const SERVICES_YAML = `services:
  - user:
      tags: [crud_service]
      types: [user]
      methods:
        - get_by_email:
            input: string
            output: user[]
  - role:
      tags: [crud_service]
      types: [role]
      methods:
        - get_by_name:
            input: string
            output: role[]
  - report:
      tags: [custom_service]
      class: ReportService
      module: ./services/custom/report
      description: Report
`;

const ROUTES_YAML = `routes:
  - getReport:
      method: GET
      path: /api/report
      service: ReportService
      function: run
  - health:
      method: GET
      path: /api/health
      service: HealthCheckService
      function: check
`;

const fixtureReader = (files: Record<string, string>) => memoryReader(files);

const textOf = (entries: GenerateEntry[], path: string): string => {
  const hit = entries.find((e) => e.kind === "content" && e.filename === path);
  assert.ok(hit, `missing entry ${path}`);
  assert.equal(hit.kind, "content");
  return hit.contents;
};

describe("generate-services", () => {
  it("emits generic services, finders, custom stubs, and indexes", async () => {
    const entries = await generate({
      reader: fixtureReader({
        "types.yaml": TYPES,
        "datasource.yaml": DATASOURCE,
        "services.yaml": SERVICES_YAML,
        "routes.yaml": ROUTES_YAML,
      }),
      settings: {},
    });

    const paths = entries.map((e) =>
      e.kind === "content" ? e.filename : e.filename,
    ).sort();
    assert.ok(paths.includes("userService.ts"), `got: ${paths.join(", ")}`);
    assert.ok(paths.includes("roleService.ts"));
    assert.ok(paths.includes("../custom/reportService.ts"));
    assert.ok(
      paths.some((p) => /health/i.test(p)),
      `health stub missing; got: ${paths.join(", ")}`,
    );
    assert.ok(paths.includes("index.ts"));
    assert.ok(paths.includes("../custom/index.ts"));
    assert.equal(
      entries.some((e) => e.filename === "tsconfig.json"),
      false,
    );
    assert.equal(
      entries.some((e) => e.kind === "patch" && e.filename === "app.ts"),
      false,
    );

    const user = textOf(entries, "userService.ts");
    assert.match(user, /export class UserService \{/);
    assert.match(user, /export type IUserService = UserService/);
    assert.doesNotMatch(user, /IEntityService/);
    assert.doesNotMatch(user, /@deterministic-code\/deterministic/);
    assert.match(user, /async find_by_email\(email: string\)/);
    assert.match(
      user,
      /from "\.\.\/\.\.\/types\/datasource\/user"/,
    );
    const role = textOf(entries, "roleService.ts");
    assert.match(role, /export class RoleService \{/);
    assert.doesNotMatch(role, /IEntityService/);
    assert.doesNotMatch(role, /UpdateRole/);

    const report = textOf(entries, "../custom/reportService.ts");
    assert.match(report, /async run\(\.\.\._args: unknown\[\]\)/);
    assert.match(report, /return \{\};/);
    const reportEntry = entries.find(
      (e) => e.kind === "content" && e.filename === "../custom/reportService.ts",
    );
    assert.ok(reportEntry);
    assert.equal(reportEntry.kind, "content");
    assert.equal(
      reportEntry.attributes?.module,
      "services/custom/reportService.ts",
    );

    const index = textOf(entries, "index.ts");
    assert.match(index, /export \{ RoleService \} from "\.\/roleService"/);
    assert.match(index, /export \{ UserService \} from "\.\/userService"/);
    assert.match(index, /export type \{ IUserService \} from "\.\/userService"/);
  });

  it("omits indexes when codegen.create_index is false", async () => {
    const entries = await generate({
      reader: fixtureReader({
        "types.yaml": TYPES,
        "datasource.yaml": DATASOURCE,
        "services.yaml": SERVICES_YAML,
        "routes.yaml": ROUTES_YAML,
      }),
      settings: { "codegen.create_index": "false" },
    });
    const paths = entries.map((e) => e.filename);
    assert.ok(paths.includes("userService.ts"));
    assert.ok(!paths.includes("index.ts"));
    assert.ok(!paths.includes("../custom/index.ts"));
  });

  it("emits description doc comments when comments=description", async () => {
    const entries = await generate({
      reader: fixtureReader({
        "types.yaml": TYPES,
        "datasource.yaml": DATASOURCE,
        "services.yaml": SERVICES_YAML,

      }),
      settings: { comments: "description" },
    });
    const user = textOf(entries, "userService.ts");
    assert.match(user, /Datasource type: standard/);
    assert.match(user, /export class UserService \{/);
    assert.doesNotMatch(user, /IEntityService/);
  });

  it("emits no doc comments when comments=none", async () => {
    const entries = await generate({
      reader: fixtureReader({
        "types.yaml": TYPES,
        "datasource.yaml": DATASOURCE,
        "services.yaml": SERVICES_YAML,

      }),
      settings: { comments: "none" },
    });
    const user = textOf(entries, "userService.ts");
    assert.ok(!user.includes("/**"));
  });

  it("does not patch app.ts for custom service modules", async () => {
    const entries = await generate({
      reader: fixtureReader({
        "types.yaml": TYPES,
        "datasource.yaml": DATASOURCE,
        "services.yaml": `services:
  - contact_import:
      tags: [custom_service]
      class: ContactImportService
      module: ./services/contact-import-service
      description: Import
`,
        "routes.yaml": ROUTES_YAML,
      }),
      settings: { "other.organize_by_feature": "true" },
    });
    assert.equal(
      entries.some((e) => e.kind === "patch" && e.filename === "app.ts"),
      false,
    );
  });

  it("emits a composite identity object type and omits every PK field", async () => {
    const entries = await generate({
      reader: fixtureReader({
        "types.yaml": `types:
  - link:
      tags: [datasource_type, view_type]
      inherits: set
      ids: [left_id, right_id]
      fields:
        - left_id:
            type: integer
        - right_id:
            type: integer
        - label:
            type: string
`,
        "datasource.yaml": `includes:
  - types:
      filter: tag == "datasource_type"
`,
        "services.yaml": `services:
  - link:
      tags: [crud_service]
      types: [link]
      methods:
        - update_by:
            input: link
            output: link
`,
      }),
      settings: {},
    });
    const link = textOf(entries, "linkService.ts");
    assert.match(link, /export class LinkService \{/);
    assert.match(link, /ICrudRepository<Link, \{ left_id: number; right_id: number \}>/);
    assert.doesNotMatch(link, /IEntityService/);
  });
});
