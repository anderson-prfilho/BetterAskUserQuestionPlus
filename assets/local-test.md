1. Launch

   ```
   npx -y @modelcontextprotocol/inspector
   ```

2. Select `Transport Type`: Streamable HTTP

3. Type `URL`: http://localhost:3456/mcp

4. Test `ask_user_question_plus` tool, use this:

   ```json
   [
     {
       "header": "Preferência de café",
       "id": "q1",
       "text": "Qual café você prefere para se manter alerta?",
       "type": "single",
       "multiSelect": false,
       "options": [
         {
           "label": "Espresso",
           "value": "espresso",
           "description": "Intenso e aromático, efeito rápido"
         },
         {
           "label": "Café americano",
           "value": "americano",
           "description": "Mais suave, bom para beber por mais tempo"
         },
         {
           "label": "Latte / cappuccino",
           "value": "latte",
           "description": "Cremoso, com bastante leite"
         },
         {
           "label": "Cold brew",
           "value": "cold_brew",
           "description": "Refrescante, menos acidez"
         },
         {
           "label": "Não bebo café",
           "value": "no_coffee",
           "description": "Chá ou outra forma de se manter alerta"
         }
       ]
     },
     {
       "header": "Música para programar",
       "id": "q2",
       "text": "Que tipo de música você gosta de ouvir ao programar? (múltipla escolha)",
       "type": "multiple",
       "multiSelect": true,
       "options": [
         {
           "label": "Eletrônica / ambiente",
           "value": "electronic",
           "description": "Ritmo estável, ajuda a focar",
           "recommended": true
         },
         {
           "label": "Clássica",
           "value": "classical",
           "description": "Calma, boa para concentração"
         },
         {
           "label": "Jazz",
           "value": "jazz",
           "description": "Descontraída, cria atmosfera"
         },
         {
           "label": "Rock / pop",
           "value": "rock_pop",
           "description": "Mais energia e ritmo"
         },
         {
           "label": "Lo-fi Hip Hop",
           "value": "lofi",
           "description": "Relaxante, boa para trabalho profundo"
         },
         {
           "label": "Ruído branco / sons da natureza",
           "value": "ambient",
           "description": "Reduz distrações e mantém o foco"
         },
         {
           "label": "Silêncio total",
           "value": "silence",
           "description": "Sem som de fundo"
         }
       ]
     },
     {
       "header": "Ambiente de trabalho",
       "id": "q3",
       "text": "Qual é o ambiente ideal para você programar?",
       "type": "single",
       "multiSelect": false,
       "options": [
         {
           "label": "Escritório em casa",
           "value": "home_office",
           "description": "Privado, confortável, você controla tudo",
           "recommended": true
         },
         {
           "label": "Cafeteria",
           "value": "cafe",
           "description": "Barulho ambiente pode ajudar a focar"
         },
         {
           "label": "Coworking",
           "value": "coworking",
           "description": "Equilíbrio entre social e foco"
         },
         {
           "label": "Escritório da empresa",
           "value": "office",
           "description": "Fácil para trabalhar em equipe"
         },
         {
           "label": "Ao ar livre / em movimento",
           "value": "outdoor",
           "description": "Flexível, trabalhe de onde estiver"
         }
       ]
     }
   ]
   ```
