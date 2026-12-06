# Pipeline

`main` é o estado desejado de produção. Todo deploy parte de um commit de `main`, e toda correção, inclusive rollback, é um commit em `main`.

Este arquivo, `deploy/pipeline.py` e os workflows são iguais em `zanarelli.dev` e `zanarelli.tech`. O que muda por site fica em `deploy/site.json`. Altere os dois repositórios juntos.

## Fluxo

| Workflow | Quando roda | O que faz |
|---|---|---|
| `security.yml` | pull request; chamado pelo deploy | CodeQL (SAST), Gitleaks (segredos), pip-audit e zizmor (supply-chain), revisão de dependências (PR), OWASP ZAP no build |
| `monitor.yml` | semanal (segunda, 06:30 UTC); manual | audita produção + backend `auth.zanarelli.dev` e varre com ZAP |
| `ci.yml` | pull request; chamado pelo deploy | testes, sintaxe JavaScript, build, checagens estáticas, carga em Chrome headless |
| `deploy.yml` | push em `main`; manual | CI, segurança, build, publicação no GitHub Pages, verificação do que está no ar, versão |
| `feed.yml` | diário (18:10 UTC); manual | coleta, valida e commita os dados; depois chama o deploy |
| `rollback.yml` | manual | restaura uma versão com um novo commit, testa e chama o deploy |

## Garantias

- Nada é publicado se o CI ou a segurança falharem. Exceção: no rollback a segurança só reporta.
- Feed vazio ou inválido não é commitado.
- Um deploy atrasado não sobrescreve um mais novo.
- Uma falha transitória da API do Pages é repetida uma vez.
- Depois de publicar, cada arquivo no ar é comparado por SHA-256 com o build.
- O feed diário também republica `main`, o que corrige divergências em até um dia.

## Versões

Formato `vAAAA.MM.DD.N` (data UTC). A tag e o GitHub Release são criados somente quando o deploy foi verificado e algo fora de `data/` mudou. O commit no ar está em `/version.json`.

```sh
python3 deploy/pipeline.py versions
curl -s "$(python3 -c 'import json; print(json.load(open("deploy/site.json"))["url"])')/version.json"
```

## Rollback

Na aba Actions, rode **Rollback** informando a versão e o motivo, ou:

```sh
gh workflow run rollback.yml -f version=v2026.01.31.1 -f reason="motivo"
```

O rollback restaura os arquivos listados em `publish` e `restore_also` da versão escolhida. Mantém os dados atuais, os workflows e `deploy/pipeline.py`. Se os testes ou a carga no navegador falharem, nada é enviado.

Limites:

- Só há rollback para versões criadas por este pipeline.
- Dados ruins: reverta o commit `chore(data)` com `git revert` e faça push. A próxima coleta pode gerar dados novos.
- Para desfazer um rollback, rode Rollback com a versão mais nova.
- Uma falha na verificação não reverte sozinha. O workflow fica vermelho e a decisão é manual.

## Rodar localmente

Requer Python 3.13, Node.js e Chrome ou Chromium.

```sh
python3 -m venv .venv && . .venv/bin/activate
pip install --require-hashes --only-binary :all: -r requirements.txt
python -m unittest discover -s tests -v
python deploy/pipeline.py build
python deploy/pipeline.py check
python deploy/pipeline.py smoke
```

## Segurança

| Controle | Onde | Bloqueia |
|---|---|---|
| SAST: CodeQL `security-extended` em JavaScript, Python e Actions | `security.yml` | achado de severidade média ou maior, ou nível `error` |
| Dependências | `security.yml` em PR; alertas do Dependabot | vulnerabilidade moderada ou maior |
| DAST: OWASP ZAP baseline (passivo) no build | `security.yml` | qualquer alerta não aceito em `deploy/zap-rules.tsv` |
| Produção: HTTPS, certificado, CSP, `security.txt`, ZAP | `monitor.yml` | falha o workflow e notifica |
| CSP restrita com Trusted Types | `index.html` | no navegador |
| Segredos | secret scanning com push protection do GitHub + Gitleaks no CI (`security.yml`) | push e CI |
| Cadeia de suprimentos | actions por SHA, dependências por hash (`pip-audit`), auditoria de workflows (`zizmor`), imagem do ZAP por versão e digest | CI |
| Backend de Auth | `audit-auth` em `monitor.yml` (TLS, headers, CORS, 401 em JWT inválido, `/docs` oculto) | semanal e manual |

Falso positivo do CodeQL: corrija o código ou suprima com justificativa; descartar o alerta na interface não libera o deploy. Alerta aceito do ZAP: acrescente a linha com o motivo. A imagem do ZAP é atualizada à mão em `deploy/zap.sh`.

Fora do alcance do GitHub Pages, que não permite definir cabeçalhos HTTP: `frame-ancestors` (clickjacking), `X-Content-Type-Options` e `Permissions-Policy`. `Strict-Transport-Security` não é enviado; o TLD `.dev` já é HTTPS obrigatório nos navegadores, o `.tech` não. Resolver exige um proxy ou CDN na frente do site. Registros CAA e DNSSEC dependem do provedor de DNS.

## Dependências

`requirements.txt` fixa versões e hashes, e o CI instala somente wheels. Para atualizar, aceite o pull request do Dependabot ou troque versão e `sha256` juntos, incluindo dependências transitivas.

## Proteção do repositório

As regras em `deploy/rulesets/` impedem force push e exclusão de `main` e tornam as tags `v*` imutáveis. Elas valem depois de aplicadas uma vez por repositório:

```sh
for rules in deploy/rulesets/*.json; do
  gh api -X POST "repos/{owner}/{repo}/rulesets" --input "$rules"
done
```

Não exija pull request nem status check em `main`: o feed e o rollback fazem push direto com o token do workflow.
