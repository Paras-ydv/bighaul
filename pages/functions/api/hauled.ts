// Passes requests on to the "haul" Worker, which keeps the total.
export const onRequest = ({
  request,
  env,
}: {
  request: Request;
  env: { HAUL: { fetch(r: Request): Promise<Response> } };
}) => env.HAUL.fetch(request);
