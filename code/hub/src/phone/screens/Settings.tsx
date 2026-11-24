import type { PhoneProps, PhoneRoute } from '../routes'

// Placeholder: replaced by the real screen
export function Settings(props: PhoneProps & { route: PhoneRoute }) {
  return <div className="p-8 text-muted">Settings {props.route.name}</div>
}
