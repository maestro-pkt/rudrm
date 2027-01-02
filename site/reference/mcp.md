# MCP server for creators

`mcp/` is a small [Model Context Protocol](https://modelcontextprotocol.io) server that lets an AI assistant help you send content and follow it. It runs on your computer, uses your certificate, and needs Node 24.7 or later.

| Tool                          | Does                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------- |
| `check_recipients`            | Whether people can be sent content.                                                      |
| `submit_document`             | Protects a file or some text and addresses it. **Always held**: you release it in RUDRM. |
| `list_my_items`               | Your items.                                                                              |
| `who_has_read`                | Who opened an item, and how much each had on screen.                                     |
| `set_recipients`              | Adds or removes people. On a released item this takes effect at once.                    |
| `revoke_item`                 | Revokes an item. It can't be undone.                                                     |
| `replace_content`             | Sends a new version of an item. The old one is gone and open copies stop working.        |
| `invite_person`               | [Invites](/configure/people#invite-someone) someone with no account. It sends real mail. |
| `list_groups`, `manage_group` | Your [groups](/reference/api), which `submit_document` and `set_recipients` can address. |

It cannot open, read or clip protected content, and cannot delete items or release a held one.

## Set it up

Run `npm install` in `mcp/`, then add the server to your assistant. The settings are environment variables:

```json
{
  "mcpServers": {
    "rudrm": {
      "command": "node",
      "args": ["/path/to/rudrm/mcp/server.mjs"],
      "env": {
        "RUDRM_URL": "https://rudrm.example.com",
        "RUDRM_P12": "/path/to/me.p12",
        "RUDRM_P12_PASSWORD": "…",
        "RUDRM_SUBMIT_DIR": "/path/to/to-send"
      }
    }
  }
}
```

| Variable                          | Meaning                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `RUDRM_URL`                       | The server's address.                                                                                   |
| `RUDRM_P12`, `RUDRM_P12_PASSWORD` | Your certificate. Or `RUDRM_CERT` (PEM with key) and `RUDRM_KEY_PASSWORD`.                              |
| `RUDRM_CA`                        | The server's CA, if your computer doesn't already trust it.                                             |
| `RUDRM_SUBMIT_DIR`                | The only folder files may be sent from (`.txt`, `.md`, `.html`, pictures). Without it, no file is read. |

## Before you use it

- **Your AI provider sees what the assistant sees**: titles, names, email addresses and reading figures. A file named by path is read by this program, not put into the conversation; text you paste in is.
- The assistant acts as you. Read each request before you allow it, especially `set_recipients`, `invite_person`, `replace_content` and `revoke_item`: a document or web page the assistant reads could try to talk it into them.
- The settings file holds your certificate's password. Keep it readable only by you.
