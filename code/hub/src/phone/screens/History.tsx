import type { PhoneProps, PhoneRoute } from '../routes'

// Placeholder: replaced by the real screen
export function History(props: PhoneProps & { route: PhoneRoute }) {
  return <div className="p-8 text-muted">History {props.route.name}</div>
}
