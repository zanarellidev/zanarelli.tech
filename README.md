# zanarelli.tech

Portal de tecnologia com curadoria diária verificada dos principais portais dos EUA e da Europa (`https://zanarelli.tech`), publicado via GitHub Pages com atualização automática via GitHub Actions.

Destaques editoriais permanecem válidos por até 48 horas a partir de `highlighted_at` (ISO 8601 com fuso). Datas ausentes, inválidas ou futuras não são exibidas, e destaques vencidos são removidos do JSON na próxima atualização do feed. Sem destaque vigente, a capa promove as publicações mais recentes com resumo: uma por fonte, software e cloud antes de mercado, fontes em alemão de fora.

Para validar localmente, use Python 3.13 em um ambiente virtual e instale as dependências versionadas:

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m unittest discover -s tests -v
```

## Desempenho

Orçamento para a prévia local, medido com Lighthouse CLI 13.6.0: CLS até 0,1 em mobile e desktop; LCP até 2,5 s em mobile e 1,5 s em desktop; no máximo 10 requisições e 350 KiB transferidos. Para validar, sirva o diretório com `python3 -m http.server 8765 --bind 127.0.0.1`, execute três medições Lighthouse independentes por perfil e compare as medianas.

A tipografia (Bricolage Grotesque e Inter, subconjunto latino, licença OFL) é servida pelo próprio site em `assets/fonts`, sem requisições a terceiros e com CSP restrita. As capas são desenhadas em SVG por `assets/cover.js` a partir do endereço de cada notícia; o site não usa imagens das fontes. O tema padrão é claro; o escuro vale quando o visitante o escolhe. A área principal ocupa a altura da janela para que o rodapé não se desloque durante a leitura do feed. O que é publicado está listado em `deploy/site.json`.

## Operação

Deploy, versões e rollback: [docs/PIPELINE.md](docs/PIPELINE.md).
