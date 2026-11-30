# GTA • Grand Tracker Auto

Painel para **Adobe Premiere Pro** que reenquadra vídeos 16:9 em **9:16** seguindo o assunto (a pessoa em cena). Ele cria keyframes de **Position (eixo X)** que você ajusta normalmente no Effect Controls.

Feito para transformar pregações gravadas para o YouTube em cortes verticais para Instagram e Reels.

## Recursos

- **Dois estilos de câmera**
  - *Trackear rosto*: acompanha o rosto continuamente.
  - *Trackear corpo*: ignora o balanço e só anda quando o assunto muda de lugar, com movimentos suaves.
- **Escolher alvo**: clique na pessoa que deve ser seguida (vale para todos os cortes do mesmo vídeo) e marque áreas para ignorar, como a banda, o telão ou o intérprete.
- **Não troca de pessoa**: se alguém passar na frente ou o alvo sair de cena, a câmera fica parada e só volta quando o alvo reaparece. Os trechos em dúvida ganham um marcador "GTA: conferir" na timeline.
- **Mapa de confiança** em cada clipe da fila: verde (seguindo), amarelo (em dúvida) e vermelho (perdido); clique para ir até o trecho.
- **Qualquer formato de sequência** (9:16, 16:9, 4:5, 1:1) com **zoom** e aviso de nitidez (ex.: 4K numa sequência 1080p até 200% sem perda).
- **Seguir também na altura** (opcional), com controle de altura do rosto.
- **Mais opções**: zona morta, suavidade, posição do rosto (centro ou deslocado para um lado), zoom, altura e ajuste automático de escala.
- **Fila de clipes**: trackeie vários clipes de uma vez, com progresso (também no ícone da barra de tarefas no Windows), tempo estimado, pausa e cancelamento. Clique num clipe para achá-lo na timeline e use "Tentar de novo os que falharam".
- **Limpar Motion**: zera o Motion dos clipes selecionados.
- **Qualidade da análise** (Rápida, Normal ou Precisa) e uso automático de **proxy**.
- **Avisos**: "Missão cumprida!", sons de sucesso e falha (a cada clipe ou ao fim da fila) com volume ajustável, e notificação do Windows ou do Mac ao terminar.
- **Atualização automática** pelas releases deste repositório, com notas da versão e botão para reiniciar o Premiere.
- **Tamanho da interface** ajustável (Pequena, Média ou Grande).

## Instalação

1. Baixe o zip da [última release](https://github.com/lchedick/grand-tracker-auto/releases/latest) e descompacte.
2. Feche o Premiere e rode o instalador:
   - **Windows:** dois cliques em `instalar_Windows.bat`.
   - **Mac (beta):** botão direito em `instalar_MacOS.command` → **Abrir** → **Abrir**.
3. Se o Python não estiver instalado, o instalador oferece instalar sozinho.
4. No Premiere: **Window → Extensions → GTA • Grand Tracker Auto V1**.

## Como usar

1. Crie uma sequência com os trechos do vídeo: vertical (1080×1920) para Reels, ou outro formato com **Zoom**.
   O clipe **não** pode estar com *Scale to Frame Size* ligado.
2. Selecione um ou mais clipes na timeline.
3. (Opcional) Leve a agulha a um momento em que a pessoa aparece bem e clique em **Escolher alvo**.
4. Clique em **Trackear**.
5. Os keyframes aparecem em **Effect Controls → Motion → Position**.

## Como funciona

1. O motor (`GrandTrackerAuto/engine/rastreador.py`) analisa o trecho do clipe: 5, 10 ou 15 quadros por segundo, conforme a qualidade escolhida.
2. Um detector de pessoas (YOLOX-nano) e um detector de rosto (YuNet) localizam as pessoas e os rostos.
3. Cada pessoa é comparada com a "assinatura" do alvo (cores da roupa, brilho, tamanho e, nos momentos de dúvida, o rosto, com o SFace). Quando ninguém combina com certeza, a câmera fica parada.
4. A trajetória é limpa (mediana + suavização sem atraso) e vira um caminho de câmera conforme o estilo escolhido.
5. O painel converte esse caminho em keyframes de Position no clipe, via ExtendScript.

## Estrutura

```
GrandTrackerAuto/          extensão CEP (o que vai para a pasta de extensões)
├── CSXS/manifest.xml
├── index.html             painel (interface)
├── js/main.js             painel (lógica)
├── jsx/host.jsx           integração com o Premiere (ExtendScript)
├── engine/                motor de rastreamento em Python + modelos ONNX
├── assets/                ícones (SVG) e sons
├── js/icons.js            ícones usados pelo painel (gerado por tools/build_icons.py)
├── CHANGELOG.md           notas de cada versão (mostradas no painel)
└── version.json           versão usada pelo atualizador
instalar_Windows.bat       instalador Windows
instalar_MacOS.command     instalador Mac (beta)
LEIA-ME.txt                guia rápido que vai junto no zip
tools/build_release.py     gera o zip da release
tools/build_icons.py       converte os SVGs exportados do Illustrator nos ícones do painel
```

## Publicar uma versão nova

Veja [RELEASE.md](RELEASE.md). O histórico de versões fica em [GrandTrackerAuto/CHANGELOG.md](GrandTrackerAuto/CHANGELOG.md).

---

Grand Tracker Auto | Desenvolvido por Lucas Chedick · [Licença MIT](LICENSE) · Licenças de terceiros em [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
