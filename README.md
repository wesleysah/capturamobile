# Captura Mobile

Versão web do Captura para iPhone, Android e desktop. Cole um link público avulso, toque em **Preparar vídeo** e baixe o arquivo. O servidor seleciona a maior qualidade que o yt-dlp conseguir obter e junta os fluxos com FFmpeg, sem recompressão. O formato depende da origem e normalmente é MP4, WebM ou MKV. O app exibe a resolução e o tamanho antes de salvar.

Esta versão trabalha com vídeo. YouTube, Instagram, TikTok, Facebook, X, Vimeo e outras plataformas estão na lista de origens aceitas. Use links que abrem sem login e vídeos que você tem permissão para baixar. O suporte muda quando as plataformas mudam seus players. Um vídeo por vez, até 1 GB por arquivo. Os quatro últimos resultados ficam disponíveis por até uma hora enquanto o servidor estiver rodando. A instalação no celular exige que o servidor esteja acessível.

## Rodar no Windows

Instale Node.js 24, Python 3.11 ou superior e FFmpeg. Confirme que `node`, `py`, `ffmpeg` e `ffprobe` funcionam no PowerShell. Extraia o ZIP e abra o PowerShell na pasta `captura-mobile`.

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install "yt-dlp[default]"
node server.mjs
```

Abra `http://127.0.0.1:8080` nesse computador.

Para um teste no iPhone pela mesma rede Wi-Fi privada, encerre o processo e execute:

```powershell
$env:HOST = "0.0.0.0"
$env:COOKIE_SECURE = "0"
$segredoCaptura = Read-Host "Crie uma senha de teste com pelo menos 12 caracteres" -AsSecureString
$env:APP_PASSWORD = [System.Net.NetworkCredential]::new("", $segredoCaptura).Password
node server.mjs
```

No iPhone, abra `http://IP-DO-PC:8080`, usando o IPv4 do PC mostrado por `ipconfig`. Permita acesso na rede privada se o firewall local pedir. Use uma senha exclusiva para esse teste, pois a conexão local acima é HTTP. Não encaminhe a porta para a internet.

## Publicar em VPS via Docker

1. Extraia o pacote, copie `.env.example` para `.env` e defina `APP_PASSWORD` com pelo menos 12 caracteres. Restrinja o arquivo com `chmod 600 .env`.
2. Rode os comandos abaixo no VPS.
3. Aponte um domínio ao VPS e configure seu proxy reverso HTTPS para `http://127.0.0.1:8080`. O contêiner fica acessível apenas ao proxy e ao próprio VPS. Mantenha o cookie seguro padrão.

```sh
docker build --pull -t captura-mobile .
docker run -d --name captura-mobile --restart unless-stopped --env-file .env -p 127.0.0.1:8080:8080 captura-mobile
```

No iPhone, abra o endereço HTTPS no Safari e use **Compartilhar → Adicionar à Tela de Início → Abrir como App da Web**. Os vídeos baixados aparecem na área de downloads do navegador ou em Arquivos, conforme a configuração do aparelho.

Para atualizar o extrator no Windows, repita o comando do pip com `--upgrade`. No Docker, refaça a imagem com `docker build --no-cache --pull -t captura-mobile .` e recrie o contêiner.
