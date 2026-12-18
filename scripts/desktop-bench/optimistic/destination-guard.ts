// Simulated native observations only. The task supplies a logical field key
// and its scope independently of whatever control happens to have focus.
export type Destination = {
  application: string
  // A particular window instance, or an explicitly windowless overlay.
  // Missing AXWindow / HWND evidence is undefined and never proves the latter.
  window: string | null
  field: string
}

type Instance = { pid: number, element: string } // AX element identity or UIA runtime ID
export type Control = Destination & Instance

export type Observation = Partial<Control> & {
  // A separate enumeration, including unfocused controls. Omit on incomplete
  // coverage. The fixture assumes the provider can supply logical field keys.
  controls?: readonly Control[]
  role?: string
  focused?: boolean
  enabled?: boolean
  editable?: boolean
  password?: boolean
}

export type Binding = {
  readonly target: Readonly<Destination>
  readonly pid: number
  readonly element: string
  consumed: boolean
}

function matches(target: Destination, current: Observation) {
  const inScope = (c: Partial<Destination>) =>
    c.application === target.application && c.window === target.window && c.field === target.field
  const candidates = current.controls?.filter(inScope)
  if (candidates?.length !== 1) return false
  const resolved = candidates[0]!
  return inScope(current) && current.pid === resolved.pid && current.element === resolved.element &&
    current.role === 'text_field' &&
    current.focused === true && current.enabled === true && current.editable === true && current.password === false
}

export function bindDestination(target: Destination | undefined, current: Observation | undefined): Binding | undefined {
  if (!target?.application?.trim() || !target.field?.trim() ||
      (target.window !== null && !target.window?.trim()) || !current || !matches(target, current)) return
  const { pid, element } = current
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 0 || !element?.trim()) return
  return { target: { ...target }, pid, element, consumed: false }
}

// As in the native adapters, consume the binding even on failure. A replacement
// field can still match every property of the logical destination.
export function recheckDestination(binding: Binding | undefined, current: Observation | undefined): boolean {
  if (!binding || binding.consumed) return false
  binding.consumed = true
  return !!current && matches(binding.target, current) &&
    current.pid === binding.pid && current.element === binding.element
}
