import type { PhoneProps, PhoneRoute } from '../routes'

// Placeholder: replaced by the real screen
export function Leak(props: PhoneProps & { route: PhoneRoute }) {
  return <div className="p-8 text-muted">Leak {props.route.name}</div>
}
