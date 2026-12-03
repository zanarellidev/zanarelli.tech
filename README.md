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

## Login com Google

`assets/auth.js` implementa OpenID Connect (fluxo implícito, `response_type=id_token`). O Client ID fica em `<meta name="google-client-id">` do `index.html`; vazio, o botão fica oculto. O token é validado (assinatura RS256 pelas chaves de `googleapis.com`, `iss`, `aud`, `exp`, `nonce`, `state`) e descartado; só nome e `sub` ficam em `localStorage` (`z_user`) por 30 dias. O site é estático: o login identifica o leitor e não protege nada. Origem e redirect autorizados no Google Cloud: `https://zanarelli.tech` e `https://zanarelli.tech/`.

## Chat

Sala pública em `assets/chat.js`; o servidor está em `chat/` (Cloudflare Worker com um Durable Object). Qualquer pessoa lê; só escreve quem entrou com Google. O navegador envia o ID token pelo WebSocket, o Worker o valida (assinatura, `iss`, `aud`, `exp`) e usa o nome da conta, nunca um nome enviado pelo cliente. Limites: 500 caracteres, uma mensagem a cada 2 s, últimas 100 mensagens, só aceita conexões vindas de `https://zanarelli.tech`. O endereço do Worker fica em `<meta name="chat-url">` e na `connect-src` da CSP; vazio, o chat some. Moderação: coloque o `sub` do administrador em `ADMIN_SUBS` (`chat/wrangler.toml`). Testes: `node --test chat/*.test.js`. Publicação do Worker: `cd chat && npx wrangler deploy` (não passa pelo pipeline do site).

