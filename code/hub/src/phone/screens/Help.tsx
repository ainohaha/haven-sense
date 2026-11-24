import type { PhoneProps, PhoneRoute } from '../routes'

// Placeholder: replaced by the real screen
export function Help(props: PhoneProps & { route: PhoneRoute }) {
  return <div className="p-8 text-muted">Help {props.route.name}</div>
}
