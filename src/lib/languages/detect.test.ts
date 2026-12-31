import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { byLanguageName, byName } from './by-name';
import { detect } from './detect';

const doc = (text: string) => Text.of(text.split('\n'));
const languageOf = (name: string, text = '') => detect(name, doc(text))?.id ?? 'unsure';

describe('the name of a file', () => {
  it.each([
    ['settings.JSON', 'json'],
    ['deploy.ps1', 'powershell'],
    ['docker-compose.yml', 'yaml'],
    ['web.config.xml', 'xml'],
    ['GroupPolicy.admx', 'xml'],
    ['services.msc', 'xml'],
    ['export.reg', 'ini'],
    ['backup.service', 'ini'],
    ['.gitconfig', 'ini'],
    ['.env', 'ini'],
    ['.env.production', 'ini'],
    ['my.cnf', 'ini'],
    ['.bashrc', 'shell'],
    ['Dockerfile', 'dockerfile'],
    ['Dockerfile.dev', 'dockerfile'],
    ['web.dockerfile', 'dockerfile'],
    ['Containerfile', 'dockerfile'],
    ['nginx.conf', 'nginx'],
    ['CMakeLists.txt', 'cmake'],
    ['Jenkinsfile', 'groovy'],
    ['Cargo.lock', 'toml'],
    ['vite.config.ts', 'typescript'],
    ['Program.cs', 'csharp'],
    ['main.CPP', 'cpp'],
    ['analysis.R', 'r'],
    ['query.kql.sql', 'sql'],
  ])('%s is %s', (name, id) => {
    expect(languageOf(name)).toBe(id);
  });

  it.each(['notes.txt', 'system.log', 'users.csv', 'install.bat', 'main.tf', 'main.bicep', 'hosts', 'Makefile'])(
    '%s stays plain, whatever is in it',
    (name) => {
      expect(languageOf(name, '{"a": 1}')).toBe('plain');
    },
  );

  it('may have something added, as copies and examples do', () => {
    for (const name of ['site.yml.bak', 'site.yml~', 'site.yaml.example', 'site.yml.2026', 'site.yml.old.1', 'site.yml-20261230']) {
      expect(languageOf(name), name).toBe('yaml');
    }
    // An old log, and not a manual page.
    expect(languageOf('syslog.1')).toBe('unsure');
    expect(languageOf('app.log.3')).toBe('plain');
  });

  it('says nothing if programs use it for different things', () => {
    for (const name of ['app.conf', 'switch.cfg', 'web.config', 'config', 'data.xyz', 'Untitled', '', '.', '~', 'İ~']) {
      expect(byName(name), name).toBeUndefined();
    }
    expect(languageOf('web.config', '<configuration><a b="c" /></configuration>')).toBe('xml');
    expect(languageOf('app.conf', '[main]\nname=a')).toBe('ini');
    expect(languageOf('site.conf', 'server {\n  listen 80;\n  root /srv;\n}')).toBe('nginx');
  });
});

describe('what a file says about itself', () => {
  it.each([
    ['#!/bin/bash', 'shell'],
    ['#!/usr/bin/env python3.14', 'python'],
    ['#! /usr/bin/env -S pwsh -NoProfile', 'powershell'],
    ['#!/usr/bin/env LANG=C perl', 'perl'],
    ['#!/usr/bin/env node', 'javascript'],
    ['<?xml version="1.0" encoding="utf-8"?>', 'xml'],
    ['<!DOCTYPE html>', 'html'],
    ['#cloud-config', 'yaml'],
    ['#Requires -Modules ExchangeOnlineManagement', 'powershell'],
    ['Windows Registry Editor Version 5.00', 'ini'],
    ['# syntax=docker/dockerfile:1', 'dockerfile'],
    ['diff --git a/a.txt b/a.txt', 'diff'],
    ['# vim: set ft=yaml ts=2 :', 'yaml'],
    ['# -*- mode: python; coding: utf-8 -*-', 'python'],
    ['// -*- C++ -*-', 'cpp'],
    ['# -*- coding: utf-8; mode: ruby -*-', 'ruby'],
  ])('%s', (line, id) => {
    expect(languageOf('file', `${line}\nabc\n`)).toBe(id);
  });

  it('can be in its last lines, also in a long file', () => {
    expect(languageOf('file', 'abc\nabc\n# vim: ft=sh\n')).toBe('shell');
    expect(languageOf('file', `${'abc\n'.repeat(50_000)}# vim: ft=sh\n`)).toBe('shell');
    expect(languageOf('file', `abc\n# vim: ft=sh\n${'abc\n'.repeat(50)}`)).toBe('shell');
    expect(languageOf('file', `${'abc\n'.repeat(50)}# vim: ft=sh\n${'abc\n'.repeat(50)}`)).toBe('unsure');
  });

  it('counts less than the name', () => {
    expect(languageOf('a.py', '#!/bin/bash')).toBe('python');
  });

  it.each(['#!/usr/bin/awk -f', '# -*- coding: utf-8 -*-', '# vim: ts=2', '#!', '# -*- mode: unheard-of -*-'])('%s says nothing', (line) => {
    expect(languageOf('file', line)).toBe('unsure');
  });
});

it('knows other names of a language', () => {
  const ids = ['ps1', 'PowerShell', 'bash', 'yml', 'dosini', 'c++', 'c#', 'js', 'terraform', 'toString'].map(
    (name) => byLanguageName(name)?.id,
  );
  expect(ids).toEqual(['powershell', 'powershell', 'shell', 'yaml', 'ini', 'cpp', 'csharp', 'javascript', 'plain', undefined]);
});
