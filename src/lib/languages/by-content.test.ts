import { describe, expect, it } from 'vitest';
import { byContent } from './by-content';

const guess = (text: string) => byContent(text)?.id ?? 'unsure';

/** The first line of each sample says what it is. The text starts after it. */
const samples = (all: string) =>
  all
    .split(/^=== /m)
    .slice(1)
    .map((part): [string, string] => [part.slice(0, part.indexOf('\n')), part.slice(part.indexOf('\n') + 1)]);

const KNOWN = samples(String.raw`
=== json, an answer of an API
{"value": [{"id": 1, "displayName": "Adele"}], "@odata.nextLink": null}
=== json, with comments
{
  // Used by the build
  "compilerOptions": {
    "strict": true, /* always */
    "lib": ["es2024", "dom"],
  },
}
=== json, one object per line
{"time":"2026-12-30T10:00:00Z","level":"info","msg":"started"}
{"time":"2026-12-30T10:00:01Z","level":"warn","msg":"slow"}
=== json, with a mistake
{
  "name": "test"
  "version": 3,
  "tags": ["a", "b"]
}
=== yaml, Kubernetes
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  labels:
    app.kubernetes.io/name: web
spec:
  replicas: 2
  template:
    spec:
      containers:
        - name: web
          image: "nginx:1.29"
          args: ["-g", "daemon off;"]
=== yaml, Compose
services:
  db:
    image: postgres:18
    environment:
      POSTGRES_PASSWORD: example
    ports:
      - "5432:5432"
=== yaml, a short one
services:
  web:
    image: nginx
    ports:
      - "80:80"
=== yaml, a pipeline with a script in it
name: CI
on: push
jobs:
  build:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v5
      - run: |
          for file in *.sh; do
            shellcheck "$file" || exit 1
          done
=== yaml, Ansible
---
- name: Install the web server
  hosts: web
  become: true
  tasks:
    - name: Install nginx
      ansible.builtin.package:
        name: nginx
        state: present
=== xml, a project
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
  </PropertyGroup>
</Project>
=== xml, after a comment
<!-- Do not change -->
<configuration><appSettings><add key="a" value="b" /></appSettings></configuration>
=== html
<div class="card">
  <p>Hello</p>
</div>
=== ini, systemd
[Unit]
Description=Backup of the database
After=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/backup.sh --full
=== ini, Git
[user]
	name = Someone
	email = someone@example.com
[core]
	autocrlf = input
=== ini, environment variables
DB_HOST=localhost
DB_PORT=5432
# Only for tests
DB_NAME=app
=== toml
[package]
name = "demo"
version = "0.1.0"
edition = "2024"

[dependencies]
serde = { version = "1", features = ["derive"] }
=== powershell, one line
Get-MgUser -All -Property Id,DisplayName | Where-Object { $_.AccountEnabled -eq $false }
=== powershell, a short script
$groups = Get-ADGroup -Filter * -SearchBase "OU=Groups,DC=example,DC=com"
foreach ($group in $groups) {
    $members = Get-ADGroupMember -Identity $group
    if ($members.Count -eq 0) {
        Write-Host "$($group.Name) is empty"
    }
}
=== powershell, a function
function Get-DiskSpace {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]
        [string]$ComputerName,
        [int]$Limit = 10
    )
    $disks = Get-CimInstance Win32_LogicalDisk -ComputerName $ComputerName
    return $disks
}
=== powershell, Exchange
Connect-ExchangeOnline -UserPrincipalName admin@example.com
Set-Mailbox -Identity "room1" -AutoReply $true
Get-Mailbox -ResultSize Unlimited | Export-Csv -Path .\boxes.csv -NoTypeInformation
=== powershell, the description of a module
@{
    RootModule = 'Backup.psm1'
    ModuleVersion = '1.2.0'
    FunctionsToExport = @('Start-Backup', 'Get-Backup')
    PrivateData = @{
        PSData = @{}
    }
}
=== powershell, a long list of parameters
function Get-Backup
{
    [CmdletBinding(DefaultParameterSetName='Name')]
    param(
        [Parameter(ParameterSetName='Name', Position=0)]
        [Alias('Id')]
        [ValidateNotNullOrEmpty()]
        [string]
        $Name,

        [switch]
        $AsJob)
=== shell, a script without its first line
set -euo pipefail
for host in web1 web2; do
  if ssh "$host" true; then
    echo "$host answers"
  fi
done
=== shell, commands
sudo apt update && sudo apt install -y nginx
sudo systemctl enable --now nginx
curl -fsSL http://localhost | head -n 5
=== shell, Docker
docker ps -a --format '{{.Names}}' | grep web | xargs -r docker rm -f
=== python
import json
from pathlib import Path

def load(path: Path) -> dict:
    with path.open() as file:
        return json.load(file)

if __name__ == "__main__":
    print(load(Path("a.json")))
=== sql, a query
SELECT u.name, COUNT(*) AS logins
FROM users u
JOIN logins l ON l.user_id = u.id
WHERE l.at > '2026-01-01'
GROUP BY u.name
ORDER BY logins DESC;
=== sql, one line
select id, name from dbo.Users where enabled = 1
=== sql, a table
CREATE TABLE servers (
  id INT PRIMARY KEY,
  name VARCHAR(64) NOT NULL
);
INSERT INTO servers VALUES (1, 'web1');
=== dockerfile
# The build
FROM node:26 AS build
WORKDIR /app
COPY . .
RUN npm ci && npm run build
=== nginx
server {
    listen 443 ssl;
    server_name example.com;
    location / {
        proxy_pass http://127.0.0.1:8080;
    }
}
=== diff
--- a/readme.txt
+++ b/readme.txt
@@ -1,2 +1,2 @@
-old
+new
`);

const UNSURE = samples(String.raw`
=== a mail
From: someone@example.com
To: helpdesk@example.com
Subject: Printer on floor 3

Hello,
the printer does not answer since this morning. Can you have a look?
=== a shopping list
Todo:
- update the servers
- order: two switches
- call the provider
=== notes
Meeting on Tuesday
We move the mailboxes first. Select the users from the list and set a date.
Run Get-Mailbox to see which ones are left.
=== an outline
Today:
  - Milk
  - Bread
Tomorrow:
  - Order: two cables
=== notes with a command
To see what is running, use this command on the server:
docker ps -a
It lists all containers. Delete the old ones after you have asked the owner.
=== a log
2026-12-30 10:00:01 INFO  Service started
2026-12-30 10:00:02 WARN  config: missing value for "timeout", using 30
2026-12-30 10:00:03 ERROR Connection refused: 10.0.0.5:5432
=== a log with levels in brackets
[2026-12-30 10:00:01] [info] Service started
[2026-12-30 10:00:02] [error] name=web1 code=500
=== a system log
Dec 30 10:00:01 web1 sshd[311]: Accepted publickey for root from 10.0.0.9 port 50122
Dec 30 10:00:02 web1 systemd[1]: Started session-4.scope.
=== systeminfo
Host Name:                 PC01
OS Name:                   Microsoft Windows 11 Pro
OS Version:                10.0.26300 N/A Build 26300
=== ipconfig
Ethernet adapter Ethernet:

   Connection-specific DNS Suffix  . : example.com
   IPv4 Address. . . . . . . . . . . : 10.0.0.20
   Subnet Mask . . . . . . . . . . . : 255.255.255.0
=== HTTP headers
HTTP/1.1 200 OK
Content-Type: text/html; charset=utf-8
Cache-Control: no-store
Location: https://example.com/
=== a table
Name,Department,Enabled
Adele Vance,Retail,True
Alex Wilber,Marketing,False
=== hosts
127.0.0.1   localhost
10.0.0.5    db.example.com db
=== addresses
10.0.0.1
10.0.0.2
web1.example.com
=== one word
hello
=== a path
C:\Program Files\Quillrack\quillrack.exe
=== a placeholder
<server> does not answer, so try <other server> first.
=== a certificate
-----BEGIN CERTIFICATE-----
MIIDdzCCAl+gAwIBAgIEAgAAuTANBgkqhkiG9w0BAQUFADBaMQswCQYDVQQGEwJJ
=== a switch
interface GigabitEthernet1/0/1
 description Uplink
 switchport mode trunk
 no shutdown
!
=== KQL
SigninLogs
| where TimeGenerated > ago(1d) and ResultType != 0
| summarize count() by UserPrincipalName
| order by count_ desc
=== a batch file
@echo off
set SOURCE=C:\Data
if exist %SOURCE% (
  copy %SOURCE%\*.txt D:\Backup
)
echo done
=== Terraform
resource "azurerm_resource_group" "main" {
  name     = "rg-demo"
  location = var.location
}
=== Bicep
param location string = resourceGroup().location
resource account 'Microsoft.Storage/storageAccounts@2025-01-01' = {
  name: 'demo'
  location: location
}
=== JavaScript
const items = await load();
for (const item of items) {
  console.log(item.name);
}
=== C#
public class Program
{
    public static void Main(string[] args)
    {
        Console.WriteLine("Hello");
    }
}
=== TypeScript declarations
export declare function start(name: string): void;
export interface Options {
  retries?: number;
}
export { start as default };
export * from './types';
=== Kotlin
import android.os.Bundle
import kotlinx.coroutines.launch

class MainActivity : Activity() {
    val retries = 3
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
    }
}
=== Swift
import Foundation
import SwiftUI

struct Row: View {
    let name: String
    var body: some View { Text(name) }
}
=== Tcl
set font [font create -family Courier]
proc start {name} {
    global font
    if {$name eq ""} {
        return 0
    }
    pack .main -side left | cat
}
=== Perl
my $name = shift;
foreach my $line (<STDIN>) {
    chomp $line;
    print "$name: $line\n" if $line =~ /error/;
}
=== a manual with a change in it
To fix this, change the file as follows.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
Then start the service again.
--- a/hosts
+++ b/hosts
@@ -1,2 +1,2 @@
-old
+new
=== PHP without its start
$name = $_GET['name'];
$list = array(1, 2, 3);
echo "Hello $name";
=== an error in Python
Traceback (most recent call last):
  File "a.py", line 3, in <module>
    main()
ValueError: not a number
=== a table of processes
  PID TTY          TIME CMD
 1201 pts/0    00:00:00 bash
 1318 pts/0    00:00:00 ps
=== Markdown notes
# Backup

- Runs every night
- Keeps **30 days**

See [the manual](https://example.com).
`);

describe('a text that says what it is', () => {
  it.each(KNOWN)('%s', (title, text) => {
    expect(guess(text)).toBe(title.split(',')[0]);
    // Files from Windows are the same, because the editor has only one kind of line break.
    expect(guess(`\n\n${text}`)).toBe(title.split(',')[0]);
  });
});

describe('a text that stays plain', () => {
  it.each(UNSURE)('%s', (_, text) => {
    expect(guess(text)).toBe('unsure');
  });
});

it('needs only the start of a long text', () => {
  const line = '{"level": "info", "text": "started"}\n';
  expect(byContent(line.repeat(2000).slice(0, 65_536), true)?.id).toBe('json');
  expect(byContent(`[${'{"a": 1},'.repeat(10_000)}`.slice(0, 65_536), true)?.id).toBe('json');
  expect(byContent('')).toBeUndefined();
  expect(byContent('\n \n')).toBeUndefined();
});

it('is quick, whatever is in the text', () => {
  const size = 65_536;
  const nasty = ['<!--', '{"', '[[', 'a ', '- ', '- a: ', ' =', '"', 'a.', '((', '$', '-*-', 'select a,', 'Get-', '\\', '/*', 'A a a a ', '\t'];
  for (const part of nasty) {
    for (const text of [part.repeat(size / part.length), `${part.repeat(300 / part.length)}\n`.repeat(200).slice(0, size)]) {
      const start = performance.now();
      byContent(text, true);
      expect(performance.now() - start, JSON.stringify(part)).toBeLessThan(150);
    }
  }
});
