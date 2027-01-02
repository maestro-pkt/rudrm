/**
 * @module tests/lib/mail-sink
 * The test stack's mail server (deploy/docker-compose.test.yml): takes any message and prints it as
 * one JSON line, which the tests read from the container's log. Nothing is delivered.
 */
import { createServer } from "node:net";

createServer((socket) => {
  let buffer = "";
  let data = null;
  let to = "";
  socket.setEncoding("utf8").on("error", () => {});
  socket.write("220 sink\r\n");
  socket.on("data", (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\r\n")) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (data !== null) {
        if (line !== ".") {
          data.push(line.replace(/^\./, ""));
          continue;
        }
        console.log(JSON.stringify({ to, message: data.join("\n") }));
        data = null;
        socket.write("250 ok\r\n");
        continue;
      }
      const verb = line.slice(0, 4).toUpperCase();
      if (verb === "RCPT") to = /<(.*)>/.exec(line)?.[1] ?? "";
      if (verb === "DATA") {
        data = [];
        socket.write("354 go\r\n");
      } else if (verb === "QUIT") socket.end("221 bye\r\n");
      else socket.write("250 ok\r\n");
    }
  });
}).listen(2525);
