# Hero Studio

[![Como Usar a Higgsfield API Sem Assinatura](https://i.ytimg.com/vi/-hlhRKRuNY0/hqdefault.jpg)](https://www.youtube.com/watch?v=-hlhRKRuNY0)

**Vídeo:** [Como Usar a Higgsfield API Sem Assinatura](https://www.youtube.com/watch?v=-hlhRKRuNY0)

por Kauã Miguel · [kc1t.com](https://kc1t.com) · [YouTube @kc_1t](https://www.youtube.com/@kc_1t)

Gerador de hero de landing page com a [Higgsfield API](https://open.higgsfield.ai): você descreve o fundo, confere o preço no `/estimate` e gera a imagem ou o vídeo em loop.

Um `index.html` e um `server.mjs`, sem dependência e sem build.

## Como rodar

1. Node 22 ou mais novo.
2. Crie uma chave em [open.higgsfield.ai](https://open.higgsfield.ai) → API keys.
3. Copie `.env.example` para `.env.local` e cole a chave:

   ```
   HF_CREDENTIALS=key-id:key-secret
   ```

4. Rode `node server.mjs` e abra `http://localhost:3140`.

A chave fica só no servidor e nunca vai pro navegador. O `.env.local` já está no `.gitignore`.
