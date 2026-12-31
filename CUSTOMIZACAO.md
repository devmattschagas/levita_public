# Guia de Customização do Levita

O Levita foi feito para que **qualquer igreja, equipe de mídia ou voluntário** consiga personalizar visual, idioma, temas, Bíblias, louvores e língua de sinais **sem precisar recompilar o programa**.

---

## 1. Customização rápida pela tela (Ajustes)

Abra **Ajustes → Sistema e Idioma**:

- **Cor principal da interface:** escolha a cor da identidade visual da sua igreja (com botão para voltar ao padrão).
- **Desempenho e leveza:**
  - **Automático:** ativa o **Modo Leve** automaticamente em computadores mais simples (ex.: Positivo, notebooks antigos, Chromebooks com pouca RAM) ou celulares.
  - **Modo Leve:** remove efeitos pesados de GPU (`backdrop-filter`, partículas contínuas) mantendo 100% da beleza, nitidez e todos os recursos.
  - **Completo:** mantém todos os efeitos visuais.
- **Fonte padrão dos louvores:** Inter, Arial, Trebuchet MS, Verdana, Tahoma, Georgia, Times New Roman ou Century Gothic.
- **Idioma:** troque instantaneamente entre Português, Español, Русский, English ou qualquer novo idioma adicionado em `locales/`.

---

## 2. Customização visual avançada com CSS (`config/custom.css`)

Crie o arquivo `config/custom.css` dentro da pasta de dados do Levita. Ele é carregado automaticamente na abertura, por cima de todos os estilos:

```css
/* Exemplo: ajustar tamanho da fonte da fila e cor da barra lateral */
:root {
  --levita-accent: #1d4ed8;
  --levita-accent-dark: #1e3a8a;
}

#main-sidebar {
  background-color: #0b132b;
}
```

---

## 3. Novos temas de projeção (`templates/`)

1. Duplique qualquer pasta dentro de `templates/` (ou use o **Editor de Temas** embutido).
2. Edite `template.json` (nome, descrição, `previewColors`, `louvorSlides`, `bibliaSlides`) e `theme.css`.
3. O novo tema aparece automaticamente em **Ajustes → Projeção e Louvores**.

---

## 4. Novos idiomas (`locales/`)

1. Copie `locales/pt-BR.json` para `locales/<codigo>.json` (ex.: `fr.json`).
2. Atualize o bloco `_meta` (`code`, `name`, `nativeName`, `direction`: `"ltr"` ou `"rtl"`).
3. Traduza as chaves desejadas — chaves não traduzidas usam `pt-BR` automaticamente como fallback.

---

## 5. Novas traduções da Bíblia (`biblia/`)

- Importe arquivos `.json` ou `.zip` diretamente em **Ajustes → Sistema e Idioma → Importar Bíblia**; ou
- Coloque uma pasta `biblia/<SIGLA>/livros/*.json` + `translation.json`. A ordenação canônica entende automaticamente Português, Espanhol, Inglês e Russo.

---

## 6. Pacotes offline de Língua de Sinais (`acessibilidade/packs/`)

- Use o **Editor de sinais offline** em **Ajustes → Língua de Sinais** para criar ou editar poses por palavra/expressão; ou
- Adicione clipes `.mp4` / `.webm` / `.gif` em `acessibilidade/packs/<id>/signs/` ou por louvor em `acessibilidade/<nome-do-louvor>/`.

---

## 7. Ganchos de extensão para desenvolvedores (`window.LevitaCustom`)

Sem alterar o núcleo do Levita, scripts/extensões podem reagir a eventos e variáveis CSS via:

```js
window.LevitaCustom.on("systemParameters", (params) => {
  console.log("Parâmetros atualizados:", params);
});

window.LevitaCustom.setCssVar("--levita-lyrics-font-family", '"Georgia", serif');
console.log("Perfil ativo:", window.LevitaCustom.getPerformanceProfile());
```
