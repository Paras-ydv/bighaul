// Passes a browser's connection on to the "haul" Worker, which runs the rooms.
export const onRequest = ({
  request,
  env,
}: {
  request: Request;
  env: { HAUL: { fetch(r: Request): Promise<Response> } };
}) => env.HAUL.fetch(request);
