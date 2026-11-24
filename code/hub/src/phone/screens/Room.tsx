import type { PhoneProps, PhoneRoute } from '../routes'

// Placeholder: replaced by the real screen
export function Room(props: PhoneProps & { route: PhoneRoute }) {
  return <div className="p-8 text-muted">Room {props.route.name}</div>
}
