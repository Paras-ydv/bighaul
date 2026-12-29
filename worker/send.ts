export function trySend(ws: WebSocket, data: string | ArrayBuffer) {
  try {
    ws.send(data);
  } catch {
    /* it is closing; webSocketClose follows */
  }
}
export const send = (ws: WebSocket, message: unknown) => trySend(ws, JSON.stringify(message));
