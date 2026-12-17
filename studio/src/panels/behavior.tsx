import * as React from "react"
import { CircleCheck, CircleX, Plus, X } from "lucide-react"

import { DerivedBadge, LockedBadge } from "@/components/dial-badges"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { tableColumns, useIntrospection, type ColumnInfo, type TableInfo } from "@/lib/introspect"
import {
  asArray,
  asDict,
  asString,
  entityBindings,
  fieldType,
  insertAtCursor,
  type Dict,
  type EditPath,
  type ScalarValue,
} from "@/lib/manifest"
import {
  SCALAR_TYPES,
  classifyType,
  formatEnum,
  parseEnum,
  parseWindow,
  type TypeChoice,
} from "@/lib/schema-types"
import { useFormulaValidation, type ValidationState } from "@/lib/validate"

/**
 * Behavior — the reproducible side of the dial: the schema (mapping target,
 * not DDL), declared metrics, and the locked-compute multi-select. Types are
 * picked from the manifest grammar, enum values edit as chips, and formulas
 * get live feedback from the engine's own parser via /api/validate-formula —
 * always against the draft, so unsaved names count.
 */

interface EditProps {
  onSet: (path: EditPath, value: ScalarValue) => void
  onRemove: (path: EditPath) => void
}

export function BehaviorPanel({
  manifest,
  onSet,
  onRemove,
}: { manifest: Dict } & EditProps) {
  const schema = asDict(manifest.schema)
  const metrics = asDict(manifest.metrics)
  const locked = asArray(asDict(manifest.behavior).computed_locked).map(asString)

  // What can be locked: declared derived fields, declared metrics — plus
  // anything currently locked (so an entry pointing at nothing can be turned off).
  const derivedFields = Object.values(schema).flatMap((fields) =>
    Object.entries(asDict(fields))
      .filter(([, value]) => fieldType(value).derived !== undefined)
      .map(([field]) => field),
  )
  const candidates = [...new Set([...derivedFields, ...Object.keys(metrics), ...locked])]

  // Name context for formula validation — from the DRAFT, so unsaved fields
  // and metrics are already known names.
  const schemaFields: Record<string, string[]> = Object.fromEntries(
    Object.entries(schema).map(([entity, fields]) => [entity, Object.keys(asDict(fields))]),
  )
  const sourceNames = Object.keys(asDict(manifest.sources))
  // Where each entity's rows are read from (draft-derived, same as the engine).
  const bindings = entityBindings(manifest)
  // Insertable tokens for formula pickers: entity.field + metric names.
  const fieldTokens = Object.entries(schemaFields).flatMap(([entity, fields]) =>
    fields.map((f) => `${entity}.${f}`),
  )

  const toggleLocked = (name: string, checked: boolean) => {
    if (checked) {
      if (!locked.includes(name)) onSet(["behavior", "computed_locked", locked.length], name)
    } else {
      const index = locked.indexOf(name)
      if (index === -1) return
      // Unchecking the last entry removes the whole key — cleaner YAML than [].
      if (locked.length === 1) onRemove(["behavior", "computed_locked"])
      else onRemove(["behavior", "computed_locked", index])
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Locked compute</CardTitle>
          <CardDescription>
            Computed in code and returned frozen — the model reasons about these values, never
            re-derives them. Lockable values are the declared derived fields and metrics.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {candidates.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              Nothing lockable yet — declare a <code>derived:</code> field or a metric first.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-6">
              {candidates.map((name) => (
                <Label key={name} className="gap-2 font-mono text-sm">
                  <Checkbox
                    checked={locked.includes(name)}
                    onCheckedChange={(checked) => toggleLocked(name, checked === true)}
                  />
                  {name}
                </Label>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {Object.entries(schema).map(([entity, fields]) => (
        <EntityCard
          key={entity}
          entity={entity}
          fields={asDict(fields)}
          locked={locked}
          binding={bindings[entity]}
          onSet={onSet}
          onRemove={onRemove}
        />
      ))}
      <AddEntityRow
        existing={Object.keys(schema)}
        onAdd={(name) => onSet(["schema", name, "id"], "string")}
      />

      <CreateEntityFromSource
        sourceNames={sourceNames}
        schemaFields={schemaFields}
        onSet={onSet}
      />

      <MetricsCard
        metrics={metrics}
        locked={locked}
        schemaFields={schemaFields}
        fieldTokens={fieldTokens}
        onSet={onSet}
        onRemove={onRemove}
      />
    </div>
  )
}

// ── schema entities ──────────────────────────────────────────────────────────

function EntityCard({
  entity,
  fields,
  locked,
  binding,
  onSet,
  onRemove,
}: {
  entity: string
  fields: Dict
  locked: string[]
  binding?: { source: string; path: string }
} & EditProps) {
  const names = Object.keys(fields)
  const base: EditPath = ["schema", entity]

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 font-mono">
          {entity}
          {binding && (
            <Badge variant="outline" className="font-mono font-normal">
              reads from {binding.source} · {binding.path.split("?")[0]}
            </Badge>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto"
            aria-label={`remove entity ${entity}`}
            onClick={() => onRemove(base)}
          >
            <X />
          </Button>
        </CardTitle>
        <CardDescription>
          Schema entity — the shape responses are mapped onto and reads come back as.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {names.map((field) => (
          <FieldEditor
            key={field}
            field={field}
            value={fields[field]}
            isLocked={locked.includes(field)}
            fields={names}
            onSet={onSet}
            onRemove={onRemove}
            onRemoveField={() =>
              // A block map with no entries would leave a dangling key — take
              // the whole entity when its last field goes.
              names.length === 1 ? onRemove(base) : onRemove([...base, field])
            }
            path={[...base, field]}
          />
        ))}
        <AddFieldRow
          existing={names}
          onAdd={(field, type) => onSet([...base, field], type)}
        />
        {binding && (
          <AddFromSource
            entity={entity}
            binding={binding}
            declared={names}
            onAdd={(col) => onSet([...base, col.name], col.type)}
          />
        )}
      </CardContent>
    </Card>
  )
}

/**
 * Columns the bound source offers that the entity does not declare yet — one
 * click maps a column in as an EXPLICIT edit with the introspected type as
 * the suggestion. The manifest never gains introspected data automatically.
 */
function AddFromSource({
  entity,
  binding,
  declared,
  onAdd,
}: {
  entity: string
  binding: { source: string; path: string }
  declared: string[]
  onAdd: (col: ColumnInfo) => void
}) {
  const { result, loading } = useIntrospection(binding.source)
  const columns = tableColumns(result, `/${entity}`).filter((c) => !declared.includes(c.name))

  if (result === null && !loading) return null
  if (result !== null && !result.ok) return null // no OpenAPI — nothing to offer, free entry stays
  if (!loading && columns.length === 0) return null

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button variant="outline" size="sm" className="self-start">
            <Plus />
            Add from {binding.source}
            {loading ? "…" : ` (${columns.length})`}
          </Button>
        }
      />
      <PopoverContent align="start" className="w-96 p-2">
        <p className="text-muted-foreground px-1 pb-2 text-xs">
          Columns <code>{binding.source}</code> serves for <code>{entity}</code> that are not
          declared yet — click to map one in.
        </p>
        <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
          {columns.map((col) => (
            <button
              key={col.name}
              type="button"
              className="hover:bg-accent flex items-start gap-2 rounded-md px-1.5 py-1 text-left"
              onClick={() => onAdd(col)}
            >
              <span className="w-36 shrink-0 truncate font-mono text-sm">{col.name}</span>
              <Badge variant="secondary" className="font-mono">
                {col.type}
              </Badge>
              {col.description && (
                <span className="text-muted-foreground min-w-0 truncate text-xs" title={col.description}>
                  {col.description}
                </span>
              )}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * One schema field row: a type select over the manifest grammar, then the
 * dedicated editor for the chosen shape — enum chips, a derived expression
 * with live engine validation, or a free input for grammar the select does
 * not know (`custom`, so nothing on disk is unrepresentable).
 *
 * Shape transitions (scalar ↔ `{ derived }`) are emitted as an ordered
 * remove + set pair — the YAML splicer refuses to overwrite a scalar with a
 * map in place (pinned in yaml-edit.test.ts).
 */
function FieldEditor({
  field,
  value,
  isLocked,
  fields,
  path,
  onSet,
  onRemove,
  onRemoveField,
}: {
  field: string
  value: unknown
  isLocked: boolean
  /** All field names of this entity — the derived formula's name context. */
  fields: string[]
  path: EditPath
  onSet: EditProps["onSet"]
  onRemove: EditProps["onRemove"]
  onRemoveField: () => void
}) {
  const t = fieldType(value)
  const shape = classifyType(value)
  // "custom" chosen from the dropdown sticks while the value still parses as
  // something else, so the free input doesn't snap back mid-edit.
  const [freeEdit, setFreeEdit] = React.useState(false)
  const choice: TypeChoice = freeEdit ? "custom" : shape

  const changeType = (next: TypeChoice) => {
    setFreeEdit(next === "custom")
    if (next === choice || next === "custom") return
    const wasMap = shape === "derived" || (typeof value === "object" && value !== null)
    if (next === "derived") {
      if (wasMap) onSet([...path, "derived"], "")
      else {
        onRemove(path)
        onSet([...path, "derived"], "")
      }
      return
    }
    const scalar = next === "enum" ? "enum[]" : next
    if (wasMap) {
      onRemove(path)
      onSet(path, scalar)
    } else {
      onSet(path, scalar)
    }
  }

  return (
    <div className="flex items-center gap-2">
      <span className="w-32 truncate font-mono text-sm">{field}</span>
      <TypeSelect value={choice} onChange={changeType} />
      {choice === "derived" && t.derived !== undefined && (
        <DerivedExpressionInput
          value={t.derived}
          fields={fields.filter((f) => f !== field)}
          onChange={(expr) => onSet([...path, "derived"], expr)}
        />
      )}
      {choice === "enum" && (
        <EnumChips
          values={parseEnum(t.type)}
          onChange={(values) => onSet(path, formatEnum(values))}
        />
      )}
      {choice === "custom" && (
        <Input
          className="flex-1 font-mono"
          value={typeof value === "string" ? value : t.type}
          placeholder="string | int | datetime | enum[a, b]"
          onChange={(e) => onSet(path, e.target.value)}
        />
      )}
      {isLocked && <LockedBadge />}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`remove field ${field}`}
        onClick={onRemoveField}
      >
        <X />
      </Button>
    </div>
  )
}

function TypeSelect({
  value,
  onChange,
}: {
  value: TypeChoice
  onChange: (next: TypeChoice) => void
}) {
  return (
    <Select value={value} onValueChange={(v: unknown) => typeof v === "string" && onChange(v as TypeChoice)}>
      <SelectTrigger className="w-28 shrink-0 font-mono" size="sm" aria-label="field type">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {SCALAR_TYPES.map((t) => (
          <SelectItem key={t} value={t} className="font-mono">
            {t}
          </SelectItem>
        ))}
        <SelectSeparator />
        <SelectItem value="enum" className="font-mono">
          enum
        </SelectItem>
        <SelectItem value="derived" className="font-mono">
          derived
        </SelectItem>
        <SelectItem value="custom" className="font-mono">
          custom…
        </SelectItem>
      </SelectContent>
    </Select>
  )
}

function DerivedExpressionInput({
  value,
  fields,
  onChange,
}: {
  value: string
  fields: string[]
  onChange: (expr: string) => void
}) {
  const check = useFormulaValidation({ kind: "derived", formula: value, fields })
  const inputRef = React.useRef<HTMLInputElement>(null)
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <DerivedBadge />
      <Input
        ref={inputRef}
        className="flex-1 font-mono"
        value={value}
        placeholder="duration_min * rpe"
        aria-invalid={check.status === "invalid" || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      <TokenPicker
        label="insert field"
        groups={[{ label: "fields", tokens: fields }]}
        onInsert={(token) =>
          onChange(insertAtCursor(value, token, inputRef.current?.selectionStart ?? null).text)
        }
      />
      <ValidationBadge state={check} />
    </div>
  )
}

/**
 * Insert-only picker beside a formula input: known names go in at the cursor,
 * the text stays the source of truth.
 */
function TokenPicker({
  label,
  groups,
  onInsert,
}: {
  label: string
  groups: { label: string; tokens: string[] }[]
  onInsert: (token: string) => void
}) {
  const nonEmpty = groups.filter((g) => g.tokens.length > 0)
  if (nonEmpty.length === 0) return null
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label={label} title={label}>
            <Plus />
          </Button>
        }
      />
      <PopoverContent align="end" className="w-64 p-2">
        <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">
          {nonEmpty.map((group) => (
            <div key={group.label} className="flex flex-col gap-1">
              <p className="text-muted-foreground px-1 text-xs">{group.label}</p>
              <div className="flex flex-wrap gap-1">
                {group.tokens.map((token) => (
                  <button
                    key={token}
                    type="button"
                    className="hover:bg-accent rounded-md border px-1.5 py-0.5 font-mono text-xs"
                    onClick={() => onInsert(token)}
                  >
                    {token}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** enum values as add/remove chips; every change is ONE set of the whole string. */
function EnumChips({
  values,
  onChange,
}: {
  values: string[]
  onChange: (values: string[]) => void
}) {
  const [draft, setDraft] = React.useState("")
  const valid = draft.trim() !== "" && !values.includes(draft.trim())

  const add = () => {
    if (!valid) return
    onChange([...values, draft.trim()])
    setDraft("")
  }

  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
      {values.map((v) => (
        <Badge key={v} variant="secondary" className="gap-1 font-mono">
          {v}
          <button
            type="button"
            aria-label={`remove ${v}`}
            className="hover:text-destructive -mr-0.5 inline-flex"
            onClick={() => onChange(values.filter((x) => x !== v))}
          >
            <X className="size-3" />
          </button>
        </Badge>
      ))}
      <Input
        className="h-7 w-28 font-mono"
        value={draft}
        placeholder="add value"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && add()}
      />
      <Button variant="outline" size="icon-sm" aria-label="add enum value" disabled={!valid} onClick={add}>
        <Plus />
      </Button>
    </div>
  )
}

function ValidationBadge({ state }: { state: ValidationState }) {
  if (state.status === "ok") {
    return (
      <Badge variant="outline" aria-label="formula valid">
        <CircleCheck />
      </Badge>
    )
  }
  if (state.status === "invalid") {
    return (
      <Badge variant="destructive" title={state.error} aria-label="formula invalid">
        <CircleX />
      </Badge>
    )
  }
  return null
}

function AddFieldRow({
  existing,
  onAdd,
}: {
  existing: string[]
  onAdd: (field: string, type: string) => void
}) {
  const [field, setField] = React.useState("")
  const [type, setType] = React.useState("string")
  const valid = field.trim() !== "" && !existing.includes(field.trim())

  const add = () => {
    if (!valid) return
    onAdd(field.trim(), type)
    setField("")
    setType("string")
  }

  return (
    <div className="flex items-center gap-2">
      <Input
        className="w-32 font-mono"
        value={field}
        placeholder="field"
        onChange={(e) => setField(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && add()}
      />
      <Select value={type} onValueChange={(v: unknown) => typeof v === "string" && setType(v)}>
        <SelectTrigger className="w-28 font-mono" size="sm" aria-label="new field type">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {SCALAR_TYPES.map((t) => (
            <SelectItem key={t} value={t} className="font-mono">
              {t}
            </SelectItem>
          ))}
          <SelectSeparator />
          <SelectItem value="enum[]" className="font-mono">
            enum
          </SelectItem>
        </SelectContent>
      </Select>
      <Button variant="outline" size="icon-sm" aria-label="add field" disabled={!valid} onClick={add}>
        <Plus />
      </Button>
    </div>
  )
}

function AddEntityRow({
  existing,
  onAdd,
}: {
  existing: string[]
  onAdd: (name: string) => void
}) {
  const [name, setName] = React.useState("")
  const valid = name.trim() !== "" && !existing.includes(name.trim())

  const add = () => {
    if (!valid) return
    onAdd(name.trim())
    setName("")
  }

  return (
    <div className="flex items-center gap-2">
      <Input
        className="w-64 font-mono"
        value={name}
        placeholder="new entity (starts with id: string)"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && add()}
      />
      <Button variant="outline" size="sm" disabled={!valid} onClick={add}>
        <Plus />
        Add entity
      </Button>
    </div>
  )
}

// ── create entity from a source table ────────────────────────────────────────

/**
 * Turn an introspected table into a schema entity in one step — its columns
 * become fields with types suggested from the source, so nothing has to be
 * retyped or held in memory. If an entity of that name already exists, this
 * fills in the columns it doesn't declare yet (existing fields are never
 * clobbered). Every field added is still an explicit edit (spec-not-code).
 */
function CreateEntityFromSource({
  sourceNames,
  schemaFields,
  onSet,
}: {
  sourceNames: string[]
  schemaFields: Record<string, string[]>
  onSet: EditProps["onSet"]
}) {
  const [source, setSource] = React.useState<string | null>(null)
  const [tablePath, setTablePath] = React.useState<string | null>(null)
  const [excluded, setExcluded] = React.useState<Set<string>>(new Set())
  const { result, loading } = useIntrospection(source)

  const tables: TableInfo[] = result && result.ok && result.kind === "openapi" ? result.tables : []
  const table = tables.find((t) => t.path === tablePath) ?? null
  const declared = table ? (schemaFields[table.name] ?? []) : []
  const isNew = table !== null && declared.length === 0

  const selectSource = (name: string) => {
    setSource(name)
    setTablePath(null)
    setExcluded(new Set())
  }
  const selectTable = (path: string) => {
    setTablePath(path)
    setExcluded(new Set())
  }
  const toggle = (col: string, on: boolean) =>
    setExcluded((prev) => {
      const next = new Set(prev)
      if (on) next.delete(col)
      else next.add(col)
      return next
    })

  const toAdd: ColumnInfo[] = table
    ? table.columns.filter((c) => !declared.includes(c.name) && !excluded.has(c.name))
    : []

  const create = () => {
    if (!table) return
    for (const col of toAdd) onSet(["schema", table.name, col.name], col.type)
    setSource(null)
    setTablePath(null)
    setExcluded(new Set())
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Create entity from a source</CardTitle>
        <CardDescription>
          Pick a table — its columns become a schema entity with types suggested from the source.
          Needs an OpenAPI source (e.g. PostgREST/Supabase).
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Select
            value={source}
            onValueChange={(v: unknown) => typeof v === "string" && selectSource(v)}
          >
            <SelectTrigger className="w-40 font-mono" size="sm" aria-label="source">
              <SelectValue placeholder="source" />
            </SelectTrigger>
            <SelectContent>
              {sourceNames.map((n) => (
                <SelectItem key={n} value={n} className="font-mono">
                  {n}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={tablePath}
            onValueChange={(v: unknown) => typeof v === "string" && selectTable(v)}
            disabled={source === null || tables.length === 0}
          >
            <SelectTrigger className="w-56 font-mono" size="sm" aria-label="table">
              <SelectValue
                placeholder={loading ? "loading…" : source && tables.length === 0 ? "no tables" : "table"}
              />
            </SelectTrigger>
            <SelectContent>
              {tables.map((t) => (
                <SelectItem key={t.path} value={t.path} className="font-mono">
                  {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {source !== null && !loading && tables.length === 0 && (
          <p className="text-muted-foreground text-xs">
            No tables — <code>{source}</code> has no OpenAPI document. Add fields manually above, or
            sample a path with Check connection on the Sources tab.
          </p>
        )}

        {table && (
          <div className="flex flex-col gap-2 rounded-md border p-2">
            <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
              {table.columns.map((col) => {
                const already = declared.includes(col.name)
                return (
                  <Label key={col.name} className="flex items-center gap-2 font-mono text-sm">
                    <Checkbox
                      checked={already || !excluded.has(col.name)}
                      disabled={already}
                      onCheckedChange={(c: unknown) => toggle(col.name, c === true)}
                    />
                    <span className="w-36 shrink-0 truncate">{col.name}</span>
                    <Badge variant="secondary" className="font-mono">
                      {col.type}
                    </Badge>
                    {already ? (
                      <span className="text-muted-foreground text-xs">declared</span>
                    ) : (
                      col.description && (
                        <span
                          className="text-muted-foreground min-w-0 truncate text-xs"
                          title={col.description}
                        >
                          {col.description}
                        </span>
                      )
                    )}
                  </Label>
                )
              })}
            </div>
            <Button size="sm" className="self-start" disabled={toAdd.length === 0} onClick={create}>
              <Plus />
              {isNew
                ? `Create entity ${table.name} (${toAdd.length} field${toAdd.length === 1 ? "" : "s"})`
                : `Add ${toAdd.length} field${toAdd.length === 1 ? "" : "s"} to ${table.name}`}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

// ── metrics ──────────────────────────────────────────────────────────────────

function MetricsCard({
  metrics,
  locked,
  schemaFields,
  fieldTokens,
  onSet,
  onRemove,
}: {
  metrics: Dict
  locked: string[]
  schemaFields: Record<string, string[]>
  fieldTokens: string[]
} & EditProps) {
  const names = Object.keys(metrics)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Metrics</CardTitle>
        <CardDescription>
          Declared formulas over the schema — windows and ratios the formula engine computes.
          Checked live against the engine's own formula grammar.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {names.map((name) => (
          <MetricRow
            key={name}
            name={name}
            def={asDict(metrics[name])}
            isLocked={locked.includes(name)}
            metricNames={names}
            schemaFields={schemaFields}
            fieldTokens={fieldTokens}
            onSet={onSet}
            onRemove={onRemove}
            onRemoveMetric={() =>
              names.length === 1 ? onRemove(["metrics"]) : onRemove(["metrics", name])
            }
          />
        ))}
        <AddMetricRow
          existing={names}
          onAdd={(name, formula) => onSet(["metrics", name, "formula"], formula)}
        />
      </CardContent>
    </Card>
  )
}

function MetricRow({
  name,
  def,
  isLocked,
  metricNames,
  schemaFields,
  fieldTokens,
  onSet,
  onRemove,
  onRemoveMetric,
}: {
  name: string
  def: Dict
  isLocked: boolean
  metricNames: string[]
  schemaFields: Record<string, string[]>
  fieldTokens: string[]
  onRemoveMetric: () => void
} & EditProps) {
  const window = asString(def.window)
  const formula = asString(def.formula)
  const check = useFormulaValidation({
    kind: "metric",
    formula,
    window: window === "" ? undefined : window,
    metrics: metricNames,
    schema: schemaFields,
  })
  const windowDays = parseWindow(window)
  const inputRef = React.useRef<HTMLInputElement>(null)
  const otherMetrics = metricNames.filter((m) => m !== name)

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span className="flex w-40 items-center gap-2 truncate font-mono text-sm">
          {name}
          {isLocked && <LockedBadge />}
        </span>
        <div className="flex items-center gap-1">
          <Input
            className="w-16 font-mono"
            type="number"
            min={1}
            value={windowDays ?? (window === "" ? "" : window)}
            placeholder="14"
            aria-label={`${name} window days`}
            onChange={(e) =>
              e.target.value === ""
                ? onRemove(["metrics", name, "window"])
                : onSet(["metrics", name, "window"], `${e.target.value}d`)
            }
          />
          <span className="text-muted-foreground font-mono text-sm">d</span>
        </div>
        <Input
          ref={inputRef}
          className="flex-1 font-mono"
          value={formula}
          placeholder="sum(session.load)"
          aria-invalid={check.status === "invalid" || undefined}
          onChange={(e) => onSet(["metrics", name, "formula"], e.target.value)}
        />
        <TokenPicker
          label={`insert into ${name}`}
          groups={[
            { label: "aggregates", tokens: ["sum()", "avg()", "min()", "max()", "last()"] },
            { label: "fields", tokens: fieldTokens },
            { label: "metrics", tokens: otherMetrics },
          ]}
          onInsert={(token) =>
            onSet(
              ["metrics", name, "formula"],
              insertAtCursor(formula, token, inputRef.current?.selectionStart ?? null).text,
            )
          }
        />
        <ValidationBadge state={check} />
        <Button variant="ghost" size="icon-sm" aria-label={`remove metric ${name}`} onClick={onRemoveMetric}>
          <X />
        </Button>
      </div>
      {check.status === "invalid" && check.error && (
        <p className="text-destructive pl-40 font-mono text-xs break-all">{check.error}</p>
      )}
    </div>
  )
}

function AddMetricRow({
  existing,
  onAdd,
}: {
  existing: string[]
  onAdd: (name: string, formula: string) => void
}) {
  const [name, setName] = React.useState("")
  const [formula, setFormula] = React.useState("")
  const valid = name.trim() !== "" && formula.trim() !== "" && !existing.includes(name.trim())

  const add = () => {
    if (!valid) return
    onAdd(name.trim(), formula.trim())
    setName("")
    setFormula("")
  }

  return (
    <div className="flex items-center gap-2">
      <Input
        className="w-40 font-mono"
        value={name}
        placeholder="metric"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && add()}
      />
      <Input
        className="flex-1 font-mono"
        value={formula}
        placeholder="sum(session.load)"
        onChange={(e) => setFormula(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && add()}
      />
      <Button variant="outline" size="icon-sm" aria-label="add metric" disabled={!valid} onClick={add}>
        <Plus />
      </Button>
    </div>
  )
}
