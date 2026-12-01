export default function ActionError({ id, message, subtle = false }: { id: string; message: string; subtle?: boolean }) {
  return message ? <div id={id} className={`action-error ${subtle ? "action-note" : "service-error"}`} role={subtle ? "note" : "alert"}>{message}</div> : null;
}
