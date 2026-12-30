/**
 * A few lines of each common language, as people write it, for gen-bench-files.mjs. `n` is different
 * every time, and the second argument is a random record.
 */
const single = (text) => text.replaceAll('\\', '/').replaceAll('"', '');

export const CODE = {
  'code.ps1': (n, { host, message }) => `# Checks ${host}
function Get-Item${n} {
    param([Parameter(Mandatory)][string]$Name, [int]$Limit = ${n})
    $found = Get-ADComputer -Filter "Name -like '$Name*'" | Where-Object { $_.Enabled -and $_.Id -gt $Limit }
    foreach ($item in $found) { Write-Host "Found $($item.Name): ${single(message)}" }
}
`,
  'code.sh': (n, { host }) => `# Checks ${host}
check_${n}() {
  local name="$1" limit=${n}
  if [ -f "/etc/$name.conf" ] && [ "$limit" -gt 5 ]; then
    grep -v '^#' "/etc/$name.conf" | awk '{print $2}' | sort -u
  else
    echo "Missing: \${name} on ${host}" >&2
  fi
}
`,
  'code.yaml': (n, { host, enabled, timestamp }) => `service-${n}:
  # Service ${n}
  image: "registry.example.com/${host}:1.${n}"
  enabled: ${enabled}
  created: ${timestamp}
  ports:
    - ${n}:80
    - "443:443"
  environment: { MODE: production, RETRIES: ${n} }
  script: |
    echo "starting"
    exec server --port ${n}
`,
  // The parser cannot use its earlier work if a comment comes before every item.
  'commented.yaml': (n, { host, enabled }) => `# Service ${n}
service-${n}:
  image: "registry.example.com/${host}:1.${n}"
  enabled: ${enabled}
  ports:
    - ${n}:80
`,
  'code.xml': (n, { host, message, enabled }) => `  <!-- ${host} -->
  <policy id="${n}" enabled="${enabled}">
    <name>Policy ${n}</name>
    <message lang="en">${single(message)}</message>
    <data><![CDATA[a < b]]></data>
  </policy>
`,
  'code.ini': (n, { host, enabled }) => `; Service ${n}
[Service ${n}]
Host = ${host}
Enabled=${enabled}
ExecStart=/usr/bin/server --port ${n} --name "%i"

`,
  'code.toml': (n, { host, enabled, timestamp }) => `# Service ${n}
[service.item-${n}]
host = "${host}"
enabled = ${enabled}
created = ${timestamp}
ports = [${n}, 80, 443]
options = { retries = ${n}, mode = 'fast' }

`,
  'code.sql': (n, { host }) => `-- Computers ${n}
SELECT c.Name, c.LastSeen, COUNT(*) AS Total
FROM dbo.Computers AS c
LEFT JOIN dbo.Policies AS p ON p.ComputerId = c.Id
WHERE c.Name LIKE '${host}%' AND c.Id > ${n}
GROUP BY c.Name, c.LastSeen
ORDER BY Total DESC;
`,
  'code.dockerfile': (n, { host }) => `# Stage ${n}
FROM node:${n}-slim AS stage${n}
ENV HOST=${host} PORT=${n}
RUN apt-get update && apt-get install -y curl \\
    && rm -rf /var/lib/apt/lists/*
COPY --chown=node:node . /app
CMD ["node", "server.js", "--port", "${n}"]
`,
  'nginx-code.conf': (n, { host }) => `# ${host}
server {
    listen ${n} ssl;
    server_name ${host}.example.com;
    location /api/${n} {
        proxy_pass http://127.0.0.1:${n};
        proxy_set_header Host $host;
    }
}
`,
  'code.py': (n, { host, message }) => `# Checks ${host}
class Check${n}(Base):
    """Looks at item ${n}."""

    def run(self, name: str, limit: int = ${n}) -> list[str]:
        found = [item for item in self.items if item.startswith(name)]
        if len(found) > limit:
            raise ValueError(f"Too many: {len(found)}")
        return found or ['${single(message)}']

`,
  'code.md': (n, { host, message }) => `## Item ${n}

The server **${host}** says *${message}*. See [the page](https://example.com/${n}) or run \`check ${n}\`.

- One thing
- Another thing with \`code\`

\`\`\`powershell
Get-Item ${n}
\`\`\`

`,
  'code.html': (n, { host, message }) => `<!-- ${host} -->
<section id="item-${n}" class="item wide">
  <h2>Item ${n}</h2>
  <p title="${host}">${single(message)} <a href="/items/${n}">More</a></p>
  <script>start(${n}, { retries: 3 });</script>
</section>
`,
  'code.css': (n) => `/* Item ${n} */
.item-${n} > a:hover,
#main .row[data-id="${n}"] {
  margin: ${n}px auto;
  color: #a0b1c2;
  background: url("images/${n}.png") no-repeat;
}
`,
  'code.js': (n, { host, message }) => `// Checks ${host}
export async function check${n}(name, { limit = ${n} } = {}) {
  const found = (await load(\`/api/\${name}/${n}\`)).filter(({ id }) => id > limit);
  if (!found.length) throw new Error('${single(message)}');
  return found.map((item) => ({ ...item, checked: true }));
}
`,
  'code.ts': (n, { host }) => `// Checks ${host}
export interface Item${n}<T extends object = {}> { id: number; name?: string; data: T[] }
export const check${n} = async (name: string, limit = ${n}): Promise<Item${n}[]> => {
  const found = (await load<Item${n}>(\`/api/\${name}\`)).filter(({ id }) => id > limit);
  return found as Item${n}[];
};
`,
  'code.cs': (n, { host }) => `/// <summary>Checks ${host}</summary>
public sealed class Check${n} : ICheck
{
    private readonly int _limit = ${n};
    public string Name { get; set; } = "${host}";
    public async Task<List<string>> RunAsync(string name) =>
        (await LoadAsync($"/api/{name}/${n}")).Where(item => item.Id > _limit).ToList();
}
`,
  'code.diff': (n, { host, message }) => `diff --git a/file${n}.txt b/file${n}.txt
index 83db48f..bf2a9c1 100644
--- a/file${n}.txt
+++ b/file${n}.txt
@@ -${n},3 +${n},3 @@
 ${host}
-${message}
+changed ${message}
`,
};
