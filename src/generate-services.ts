import { toNative } from "./deterministic-type-converter.ts";
import { fill } from "@deterministic-code/generators-common/fill";
import type { GenerateContext } from "@deterministic-code/generators-common/generate-context";
import { content, type GenerateEntry } from "@deterministic-code/generators-common/generate-entry";
import {
  SERVICES_YAML,
  crudConvention,
  serviceHasTag,
  typeHasTag,
} from "@deterministic-code/generators-common/spec-types";
import {
  DeterministicParser,
  type IDeterministic,
  type ParsedService,
  type Type,
} from "@deterministic-code/deterministic-generators-common/parser";
import { bag, Emit } from "./emit.ts";
import { genericTmpl, indexTmpl } from "./resources/services.ts";

const CRUD_TAG = "crud_service";
const CUSTOM_TAG = "custom_service";

class Generator extends Emit {
  from(deterministic: IDeterministic): GenerateEntry[] {
    const typesByName = new Map(
      deterministic.expandedTypes.map((t) => [t.name, t]),
    );
    const crud: ParsedService[] = [];
    const entries: GenerateEntry[] = [];
    for (const svc of deterministic.services.services) {
      const kind = this.kind(svc);
      if (kind === "skip") continue;
      const file = this.crud(svc, typesByName);
      crud.push(svc);
      entries.push(file);
    }
    if (this.settings.createIndex && crud.length > 0) {
      entries.push(...this.indexes(crud));
    }
    return entries;
  }

  private kind(svc: ParsedService): "crud" | "skip" {
    const crud = serviceHasTag(svc, CRUD_TAG);
    const custom = serviceHasTag(svc, CUSTOM_TAG);
    if (crud && custom) {
      throw new Error(`service '${svc.name}' has both ${CRUD_TAG} and ${CUSTOM_TAG}`);
    }
    if (crud) return "crud";
    if (custom) return "skip";
    throw new Error(
      `service '${svc.name}': no generator for tags [${svc.tags.join(", ")}]`,
    );
  }

  private crud(
    svc: ParsedService,
    typesByName: Map<string, Type>,
  ): GenerateEntry {
    if (svc.types.length !== 1) {
      throw new Error(`service '${svc.name}' needs exactly one bound type`);
    }
    const boundName = svc.types[0]!;
    const bound = typesByName.get(boundName);
    if (bound === undefined) {
      throw new Error(`service '${svc.name}': unknown type '${boundName}'`);
    }
    const typeName = this.casing.convertTypes(boundName);
    const className = this.casing.serviceClassName(svc.name);
    const interfaceName = this.casing.serviceInterfaceName(svc.name);
    const generatePath = this.imports.service(svc.name);
    const typeHome = typeHasTag(bound, "datasource_type")
      ? this.imports.datasourceRel(boundName)
      : this.imports.viewRel(boundName);
    const typeImportPath = this.imports.spec(
      this.imports.serviceRel(svc.name),
      typeHome,
    );
    const getBy: Record<string, string>[] = [];
    let updateBy: Record<string, string> | undefined;
    let deleteBy: Record<string, string> | undefined;
    for (const method of svc.methods) {
      const convention = crudConvention(method, bound);
      const methodName = this.casing.convertFields(method.name);
      if (convention.kind === "get_by") {
        const field = bound.fields.find((f) => f.name === convention.field)!;
        getBy.push({
          method: methodName,
          param: this.casing.fieldIdent(convention.field),
          paramType: toNative(field.type),
          field: this.casing.convertFields(convention.field),
        });
      } else if (convention.kind === "update_by") {
        updateBy = { method: methodName };
      } else {
        deleteBy = { method: methodName };
      }
    }
    return content(
      generatePath,
      fill(genericTmpl, {
        simpleDoc: this.settings.simpleDoc,
        descriptionDoc: this.settings.descriptionDoc,
        typeImport: true,
        typeName,
        typeImportPath,
        interfaceName,
        className,
        getBy,
        updateBy,
        deleteBy,
      }),
      bag({
        module: this.imports.serviceRel(svc.name),
        exports: [className, interfaceName],
        imports: [typeHome],
        uses: [typeName],
      }),
    );
  }

  private indexes(crud: ParsedService[]): GenerateEntry[] {
    const sorted = [...crud].sort((a, b) => a.name.localeCompare(b.name));
    const index = this.imports.index(this.imports.service(sorted[0]!.name));
    if (!index) return [];
    const exports = sorted
      .flatMap((c) => [
        this.casing.serviceClassName(c.name),
        this.casing.serviceInterfaceName(c.name),
      ])
      .join(", ");
    return [
      content(
        index,
        fill(indexTmpl, {
          types: sorted.map((c) => ({
            className: this.casing.serviceClassName(c.name),
            interfaceName: this.casing.serviceInterfaceName(c.name),
            fileBase: this.casing.fileBase(`${c.name}_service`),
          })),
        }),
        bag({
          module: this.imports
            .serviceRel(sorted[0]!.name)
            .replace(/[^/]+$/, "index.ts"),
          exports,
          imports: sorted.map((c) => this.imports.serviceRel(c.name)),
          uses: exports,
        }),
      ),
    ];
  }
}

/** Returns attributed entries. Cross-lane type imports need host `finalizeEntries` with views/datasource entries. */
export const generate = async (
  ctx: GenerateContext,
): Promise<GenerateEntry[]> => {
  await ctx.reader.read(SERVICES_YAML);
  const generator = new Generator(ctx.settings);
  return generator.from(
    await DeterministicParser(ctx.reader).parse(ctx.settings),
  );
};
