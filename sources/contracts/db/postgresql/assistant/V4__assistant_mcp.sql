-- egradx-assistant P3: an organization's switch for the MCP server (egradx-assistant-mcp; contracts/assistant/README.md,
-- section 14). Off by default: outside agents reach an organization's tools only after its administrator turns this on,
-- and only when the application runs the MCP module with egradx.assistant.mcp.enabled=true.
--
-- Applied by egradx-assistant (with V1). V2, V3 and V5 come with egradx-assistant-knowledge into the same history
-- table, which accepts them out of order, so the two modules may be added in either order.

ALTER TABLE egradx_assistant_settings ADD COLUMN mcp_enabled BOOLEAN NOT NULL DEFAULT FALSE;
