import type { PhoneProps, PhoneRoute } from '../routes'

// Placeholder: replaced by the real screen
export function HelpOnWay(props: PhoneProps & { route: PhoneRoute }) {
  return <div className="p-8 text-muted">HelpOnWay {props.route.name}</div>
}
