export default function ActionError({ id, message }: { id: string; message: string }) {
  return message ? <div id={id} className="service-error action-error" role="alert">{message}</div> : null;
}
