import type { PhoneProps, PhoneRoute } from '../routes'

// Placeholder: replaced by the real screen
export function Birds(props: PhoneProps & { route: PhoneRoute }) {
  return <div className="p-8 text-muted">Birds {props.route.name}</div>
}
