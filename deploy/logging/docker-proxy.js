// njs, run by docker-proxy.conf: answers "inspect this container" without its environment variables.
// Anything that isn't a JSON object with a Config is refused, so that nothing passes unfiltered.
async function inspect(r) {
  if (r.method !== "GET") return r.return(403);
  const reply = await r.subrequest("/_docker" + r.uri, {
    args: r.variables.args || "",
  });
  if (reply.status !== 200) return r.return(reply.status, reply.responseText);
  let details;
  try {
    details = JSON.parse(reply.responseText);
    delete details.Config.Env;
  } catch (e) {
    return r.return(502);
  }
  r.headersOut["Content-Type"] = "application/json";
  r.return(200, JSON.stringify(details));
}

export default { inspect };
