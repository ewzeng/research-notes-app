local M = {}

local config = {
  service_url = vim.env.RESEARCH_NOTES_SERVICE_URL,
  token = vim.env.RESEARCH_NOTES_TOKEN,
}

local function request(method, route, body, on_done)
  if not config.service_url or not config.token then
    vim.notify("Research Notes service is not configured", vim.log.levels.ERROR)
    return
  end
  local args = {
    "curl", "-fsS", "-X", method,
    "-H", "Authorization: Bearer " .. config.token,
    "-H", "Content-Type: application/json",
  }
  if body then
    vim.list_extend(args, { "--data-binary", vim.json.encode(body) })
  end
  table.insert(args, config.service_url .. route)
  vim.system(args, { text = true }, function(result)
    vim.schedule(function()
      if result.code ~= 0 then
        vim.notify("Research Notes: " .. vim.trim(result.stderr or result.stdout), vim.log.levels.ERROR)
      elseif on_done then
        on_done(result.stdout)
      end
    end)
  end)
end

local function ui(command)
  request("POST", "/api/ui/command", { command = command })
end

local function tex_escape(value)
  local replacements = {
    ["\\"] = "\\textbackslash{}",
    ["%"] = "\\%",
    ["#"] = "\\#",
    ["$"] = "\\$",
    ["&"] = "\\&",
    ["_"] = "\\_",
    ["{"] = "\\{",
    ["}"] = "\\}",
    ["~"] = "\\textasciitilde{}",
    ["^"] = "\\textasciicircum{}",
  }
  return value:gsub("([\\%%#$&_{}~^])", function(character) return replacements[character] end)
end
function M.mark_incorrect()
  if vim.api.nvim_get_mode().mode ~= "V" then
    vim.notify("Select complete lines with Shift+V, then run this mapping again.", vim.log.levels.INFO)
    return
  end

  local anchor = vim.fn.getpos("v")[2]
  local cursor = vim.api.nvim_win_get_cursor(0)[1]
  local first = math.min(anchor, cursor)
  local last = math.max(anchor, cursor)
  local buffer = vim.api.nvim_get_current_buf()
  local selected = vim.api.nvim_buf_get_lines(buffer, first - 1, last, false)
  if #selected == 0 then return end

  vim.ui.input({ prompt = "Comment underneath (leave blank for none): " }, function(comment)
    if comment == nil or not vim.api.nvim_buf_is_valid(buffer) then return end
    local replacement = { "\\begin{researchincorrect}" }
    vim.list_extend(replacement, selected)
    table.insert(replacement, "\\end{researchincorrect}")
    comment = comment:gsub("^%s+", ""):gsub("%s+$", "")
    if comment ~= "" then
      table.insert(replacement, "\\researchincorrectcomment{" .. tex_escape(comment) .. "}")
    end
    vim.api.nvim_buf_set_lines(buffer, first - 1, last, false, replacement)
    vim.api.nvim_win_set_cursor(0, { first + #selected + 1, 0 })
  end)
end

function M.setup(options)
  config = vim.tbl_extend("force", config, options or {})

  -- The application owns compilation in this session; VimTeX editing features remain.
  vim.g.vimtex_compiler_enabled = 0

  local map = function(lhs, command, description)
    vim.keymap.set("n", lhs, function() ui(command) end, { desc = description, silent = true })
  end
  map("<leader>np", "switch-project", "Research notes: project")
  map("<leader>nn", "switch-note", "Research notes: note")
  map("<leader>ns", "search", "Research notes: saved-file search")
  map("<leader>nl", "insert-link", "Research notes: insert link")
  map("<leader>ni", "add-issue", "Research notes: add issue")
  map("<leader>nv", "source-to-pdf", "Research notes: source to PDF")

  vim.api.nvim_create_user_command("ResearchNotesSaveBuild", function()
    vim.cmd.write()
  end, { desc = "Save and build the active research note" })
  vim.keymap.set("n", "<leader>nb", "<cmd>ResearchNotesSaveBuild<cr>", { desc = "Research notes: save and build" })

  local group = vim.api.nvim_create_augroup("ResearchNotesBridge", { clear = true })
  vim.api.nvim_create_autocmd("BufWritePost", {
    group = group,
    pattern = "*.tex",
    callback = function(event)
      request("POST", "/api/editor/saved", { file = vim.api.nvim_buf_get_name(event.buf) })
    end,
  })
end

return M
