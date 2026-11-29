# zanarelli.tech

Portal de tecnologia com curadoria diária verificada dos principais portais dos EUA e da Europa (`https://zanarelli.tech`), publicado via GitHub Pages com atualização automática via GitHub Actions.

Destaques editoriais permanecem válidos por até 48 horas a partir de `highlighted_at` (ISO 8601 com fuso). Datas ausentes, inválidas ou futuras não são exibidas, e destaques vencidos são removidos do JSON na próxima atualização do feed.

Para validar localmente, use Python 3.13 em um ambiente virtual e instale as dependências versionadas:

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m unittest discover -s tests -v
```

## Desempenho

Orçamento para a prévia local, medido com Lighthouse CLI 13.6.0: CLS até 0,1 em mobile e desktop; LCP até 2,5 s em mobile e 1,5 s em desktop; no máximo 10 requisições e 350 KiB transferidos. Para validar, sirva o diretório com `python3 -m http.server 8765 --bind 127.0.0.1`, execute três medições Lighthouse independentes por perfil e compare as medianas.

Na mediana de três medições após as otimizações, mobile marcou desempenho 100, CLS 0,0049, LCP 407 ms, 6 requisições e 70.742 bytes; desktop marcou desempenho 100, CLS 0,0050, LCP 402 ms, 6 requisições e 70.742 bytes. A referência anterior foi uma medição única: mobile marcou desempenho 89, CLS 0, LCP 3.736 ms, 11 requisições e 342.539 bytes; desktop marcou desempenho 76, CLS 0,885, LCP 579 ms, 11 requisições e 342.645 bytes. Como a referência é uma amostra única, a comparação é indicativa; repita três vezes para comparações futuras.

A tipografia usa pilhas do sistema, sem downloads de fontes externas, mantendo a CSP restrita. O esqueleto acessível reserva o espaço dos destaques durante a leitura do feed e é ocultado se a carga falhar ou não houver destaques. O deploy do GitHub Pages é acionado por push em `main`; o workflow publica também `scripts/` e `styles.css`.
