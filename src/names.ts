/**
 * Replaces tscircuit's internal trace ids (`source_trace_7`) in `text` with the traces' names as written
 * (`<trace name="L_SW4">`), or their display names when they have none. The routing data guided-lanes
 * receives carries only the ids; the names live in the circuit json.
 */
export function nameTraces(text: string, circuitJson: readonly unknown[]): string {
  const names = new Map<string, string>()
  for (const e of circuitJson as any[])
    if (e?.type === "source_trace" && (e.name ?? e.display_name)) names.set(e.source_trace_id, e.name ?? e.display_name)
  return text.replace(/\bsource_trace_\d+\b/g, (id) => names.get(id) ?? id)
}

/** The circuit json of a circuit mid-render (its db), without triggering a render. */
export function circuitJsonOf(circuit: { getCircuitJson(): unknown[] }): unknown[] {
  const db = (circuit as { db?: { toArray?(): unknown[] } }).db
  return db?.toArray ? db.toArray() : circuit.getCircuitJson()
}
