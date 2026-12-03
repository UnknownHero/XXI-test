import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'

test('SQL приложения принадлежит адаптеру SQLite; предметные модели не импортируют приложение', () => {
  const violations: string[] = []
  for (const file of globSync('src/**/*.{ts,tsx}')) {
    if (file.startsWith('src/infrastructure/sqlite/')) continue
    const tree = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    function check(node: ts.Node) {
      // Moving SQL strings without moving statement execution still leaks SQLite into use cases.
      if (
        ts.isCallExpression(node) &&
        ((ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'prepare') ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'getDb'))
      ) {
        violations.push(
          `${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} — обход репозитория`,
        )
      }
      if (
        (ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) &&
        /^\s*(?:SELECT\s+[\s\S]*\bFROM\b|INSERT(?: OR \w+)? INTO |UPDATE \w+ SET |DELETE FROM |CREATE TABLE )/i.test(
          node.text,
        )
      )
        violations.push(
          `${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} — SQL`,
        )
      if (
        file.startsWith('src/domain/') &&
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text.startsWith('..')
      )
        violations.push(`${file}: импорт ${node.moduleSpecifier.text}`)
      ts.forEachChild(node, check)
    }
    check(tree)
  }
  assert.deepEqual(violations, [])
})
