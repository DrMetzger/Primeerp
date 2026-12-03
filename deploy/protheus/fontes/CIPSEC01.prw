#Include "Protheus.ch"

/*/{Protheus.doc} CIPSEC01
Importador de privilegios da CIPLA (Prime ERP / Prime Hub).

Le a matriz de acessos (CSV exportado da planilha, uma linha por
GRUPO x PROGRAMA) e, conforme o modo, valida, diagnostica a API de
seguranca desta versao do Protheus, cria os grupos e (apos o DIAG
confirmar a estrutura) grava o acesso por rotina.

Modos (1o parametro):
  "DIAG"    - SO LEITURA. Descobre o model de grupo e o formato do
              acesso por rotina nesta base e mostra na tela/console.
  "SIMULAR" - (padrao) Le e valida o CSV, mostra o resumo. Nao grava.
  "GRUPOS"  - Cria/atualiza os grupos (GRP_COD/GRP_DESC) via MVC.
  "ACESSO"  - Grava o acesso por rotina (so roda apos DIAG validado e
              com lConfirma=.T.).

Uso interativo: U_CIPSEC01() pergunta o modo e pede o CSV.
Uso headless  : U_CIPSEC01("SIMULAR", "/caminho/matriz.csv", .F.)

Layout do CSV (;), Windows-1252, 1a linha = cabecalho:
  GRUPO;MODULO;PROGRAMA;DESCRICAO;UTILIZADOR;INCLUIR;ALTERAR;EXCLUIR;VISUALIZAR;TOTAL;GERAL;ESPECIAL

ATENCAO: rodar sempre primeiro em HOMOLOGACAO, por administrador
autorizado. Nao mexe nos menus padrao da TOTVS.

@author  Prime ERP
@since   03/12/2026
@version P12
/*/
User Function CIPSEC01(cModo, cArq, lConfirma)
    Local cTxt    := ""
    Local aLinhas := {}
    Local aDados  := {}
    Local cResumo := ""
    Local cGrpMdl := ""

    Default cModo     := ""
    Default cArq      := ""
    Default lConfirma := .F.

    cModo := Upper(AllTrim(cModo))

    // Modo interativo (sem parametros): pergunta o que fazer.
    If Empty(cModo)
        cModo := CipMenu()
        If Empty(cModo)
            Return Nil
        EndIf
    EndIf

    // DIAG nao precisa de CSV; os demais precisam.
    If cModo == "DIAG"
        cTxt := CipDiag(@cGrpMdl)
        CipShow("CIPSEC01 - Diagnostico da API de seguranca", cTxt)
        Return Nil
    EndIf

    // Carrega o CSV (interativo pede o arquivo).
    If Empty(cArq)
        cArq := cGetFile("CSV (*.csv)|*.csv", "Matriz de privilegios CIPLA")
    EndIf
    If Empty(cArq)
        Return Nil
    EndIf

    aLinhas := CipLer(cArq, @cResumo)
    If Empty(aLinhas)
        CipShow("CIPSEC01", "Arquivo vazio, invalido ou cabecalho incompativel." + CRLF + cResumo)
        Return Nil
    EndIf

    aDados := CipParse(aLinhas, @cResumo)

    Do Case
    Case cModo == "SIMULAR"
        CipShow("CIPSEC01 - Simulacao (nada gravado)", cResumo)

    Case cModo == "GRUPOS"
        cTxt := CipGrup(aDados, lConfirma)
        CipShow("CIPSEC01 - Grupos", cResumo + CRLF + CRLF + cTxt)

    Case cModo == "ACESSO"
        cTxt := CipAcess(aDados, lConfirma)
        CipShow("CIPSEC01 - Acesso por rotina", cResumo + CRLF + CRLF + cTxt)

    Otherwise
        CipShow("CIPSEC01", "Modo desconhecido: " + cModo)
    EndCase

Return Nil

//-------------------------------------------------------------------
// Wrapper headless do DIAG (chamavel por outro fonte / REST).
// Devolve o texto do diagnostico (so leitura).
//-------------------------------------------------------------------
User Function CIPDIAG()
    Local cGrpMdl := ""
    Local cTxt    := ""
    Local bBlk    := ErrorBlock({|e| Break(e)})  // faz Begin Sequence capturar erro de runtime
    Begin Sequence
        cTxt := CipDiag(@cGrpMdl)
    Recover
        cTxt := "EXCECAO no DIAG (ver console_rest.log)."
    End Sequence
    ErrorBlock(bBlk)
Return cTxt

//-------------------------------------------------------------------
// Teste controlado (headless): cria UM grupo de teste e reporta.
// Usado so para provar a gravacao do grupo na base de laboratorio.
//-------------------------------------------------------------------
User Function CIPGT()
    Local cErr := ""
    Local cTxt := ""
    Local lOk  := .F.
    Local bBlk := ErrorBlock({|e| Break(e)})
    Begin Sequence
        lOk := CipNewG("FWGROUPACCOUNTDATA", "ZZCIP9001", "TESTE CIPSEC - PODE REMOVER", @cErr)
    Recover
        lOk := .F. ; cErr := "excecao no teste"
    End Sequence
    ErrorBlock(bBlk)
    cTxt := "CipNewG ZZCIP9001 -> " + Iif(lOk, "CRIADO OK", "FALHOU: " + cErr)
    ConOut("CIPSEC01-CIPGT: " + cTxt)
Return cTxt

//-------------------------------------------------------------------
// Menu simples de modo (interativo).
//-------------------------------------------------------------------
Static Function CipMenu()
    Local aOp := {"DIAG (so leitura)", "SIMULAR (validar CSV)", "GRUPOS (criar grupos)", "ACESSO (gravar acessos)"}
    Local nOp := 0
    Local cRet := ""
    nOp := Aviso("CIPSEC01", "O que deseja fazer?", aOp, 3)
    Do Case
    Case nOp == 1 ; cRet := "DIAG"
    Case nOp == 2 ; cRet := "SIMULAR"
    Case nOp == 3 ; cRet := "GRUPOS"
    Case nOp == 4 ; cRet := "ACESSO"
    EndCase
Return cRet

//-------------------------------------------------------------------
// Le o CSV em memoria. Devolve array de arrays {grupo,modulo,prog,...}.
// Preenche cResumo (por referencia) com contagens e inconsistencias.
//-------------------------------------------------------------------
Static Function CipLer(cArq, cResumo)
    Local cTxt  := ""
    Local aLin  := {}
    Local aRet  := {}
    Local nI    := 0
    Local cCab  := "GRUPO;MODULO;PROGRAMA"
    Local cL    := ""

    Default cResumo := ""
    cResumo := ""

    cTxt := MemoRead(cArq)
    If Empty(cTxt)
        cResumo := "Nao consegui ler o arquivo (vazio?)."
        Return {}
    EndIf
    aLin := StrTokArr(StrTran(cTxt, Chr(13), ""), Chr(10))
    If Len(aLin) < 2
        cResumo := "Arquivo sem registros."
        Return {}
    EndIf
    // valida cabecalho (comeca com GRUPO;MODULO;PROGRAMA)
    If !(Upper(Left(AllTrim(aLin[1]), Len(cCab))) == cCab)
        cResumo := "Cabecalho incompativel. Esperado comecar com: " + cCab
        Return {}
    EndIf
    For nI := 2 To Len(aLin)
        cL := AllTrim(aLin[nI])
        If Empty(cL)
            Loop
        EndIf
        AAdd(aRet, CipSplit(cL))
    Next nI
Return aRet

//-------------------------------------------------------------------
// Divide uma linha por ";" preservando campos vazios.
//-------------------------------------------------------------------
Static Function CipSplit(cLinha)
    Local aRet := {}
    Local nPos := 0
    Local nIni := 1
    For nPos := 1 To Len(cLinha)
        If SubStr(cLinha, nPos, 1) == ";"
            AAdd(aRet, AllTrim(SubStr(cLinha, nIni, nPos - nIni)))
            nIni := nPos + 1
        EndIf
    Next nPos
    AAdd(aRet, AllTrim(SubStr(cLinha, nIni)))
Return aRet

//-------------------------------------------------------------------
// Agrupa as linhas por GRUPO. Devolve {{cGrupo, aRotinas}, ...} onde
// aRotinas = {{cProg, cAcesso}, ...}. Preenche cResumo com contagens.
//-------------------------------------------------------------------
Static Function CipParse(aLinhas, cResumo)
    Local aGrp  := {}
    Local nI    := 0
    Local nP    := 0
    Local cG    := ""
    Local cProg := ""
    Local cAc   := ""
    Local nRot  := 0
    Local nErr  := 0

    Default cResumo := ""

    For nI := 1 To Len(aLinhas)
        If Len(aLinhas[nI]) < 3
            nErr++
            Loop
        EndIf
        cG    := aLinhas[nI][1]
        cProg := aLinhas[nI][3]
        If Empty(cG) .Or. Empty(cProg)
            nErr++
            Loop
        EndIf
        cAc := CipAcMod(aLinhas[nI])
        nP := AScan(aGrp, {|x| x[1] == cG})
        If nP == 0
            AAdd(aGrp, {cG, {}})
            nP := Len(aGrp)
        EndIf
        AAdd(aGrp[nP][2], {cProg, cAc})
        nRot++
    Next nI

    cResumo := "Grupos: " + cValToChar(Len(aGrp)) + CRLF
    cResumo += "Rotinas (linhas) carregadas: " + cValToChar(nRot) + CRLF
    cResumo += "Linhas ignoradas (layout/vazio): " + cValToChar(nErr) + CRLF
    For nI := 1 To Len(aGrp)
        cResumo += "  " + aGrp[nI][1] + ": " + cValToChar(Len(aGrp[nI][2])) + " rotinas" + CRLF
        If nI >= 40
            cResumo += "  ..." + CRLF
            Exit
        EndIf
    Next nI
Return aGrp

//-------------------------------------------------------------------
// Converte as colunas de operacao (INC/ALT/EXC/VIS/TOT/GER/ESP) numa
// string legivel de acesso. Colunas (apos GRUPO;MODULO;PROGRAMA;DESC;UTIL):
//   6=INCLUIR 7=ALTERAR 8=EXCLUIR 9=VISUALIZAR 10=TOTAL 11=GERAL 12=ESPECIAL
//-------------------------------------------------------------------
Static Function CipAcMod(aCol)
    Local cAc := ""
    Local nN  := Len(aCol)
    If nN >= 11 .And. CipX(aCol[11])   // GERAL
        Return "GERAL"
    EndIf
    If nN >= 10 .And. CipX(aCol[10])   // TOTAL
        Return "TOTAL"
    EndIf
    If nN >= 6 .And. CipX(aCol[6])
        cAc += "I"
    EndIf
    If nN >= 7 .And. CipX(aCol[7])
        cAc += "A"
    EndIf
    If nN >= 8 .And. CipX(aCol[8])
        cAc += "E"
    EndIf
    If nN >= 9 .And. CipX(aCol[9])
        cAc += "V"
    EndIf
    If Empty(cAc)
        cAc := "?"
    EndIf
Return cAc

Static Function CipX(c)
    Local lRet := .F.
    If ValType(c) == "C"
        lRet := (Upper(AllTrim(c)) == "X")
    EndIf
Return lRet

//-------------------------------------------------------------------
// DIAG: SO LEITURA. Descobre qual model de grupo carrega nesta versao
// e devolve a estrutura (sub-models e campos) + amostra de acessos.
// Devolve texto; preenche cGrpMdl (ref) com o id do model que carregou.
//-------------------------------------------------------------------
Static Function CipDiag(cGrpMdl)
    Local cTxt  := ""
    Local aCand := {"FWGRPACCOUNTDATA", "FWGROUPACCOUNTDATA", "GRPACCOUNTDATA", ;
                    "FWCADGRUPO", "FWUSERGROUP", "GRUPO", "FWGROUP"}
    Local nI    := 0
    Local cId   := ""
    Local oMdl  := Nil

    Default cGrpMdl := ""
    cGrpMdl := ""

    cTxt += "=== CIPSEC01 DIAG - API de seguranca (so leitura) ===" + CRLF

    For nI := 1 To Len(aCand)
        cId  := aCand[nI]
        oMdl := Nil
        Begin Sequence
            oMdl := FWLoadModel(cId)
        Recover
            oMdl := Nil
        End Sequence
        If oMdl == Nil
            cTxt += "model " + cId + ": nao carrega" + CRLF
        Else
            cTxt += "-------------------------------------------" + CRLF
            cTxt += "model " + cId + ": CARREGA OK" + CRLF
            If Empty(cGrpMdl)
                cGrpMdl := cId
            EndIf
            cTxt += CipMdlDmp(oMdl)
            Begin Sequence
                oMdl:Destroy()
            Recover
            End Sequence
        EndIf
    Next nI

    cTxt += "-------------------------------------------" + CRLF
    If Empty(cGrpMdl)
        cTxt += "Nenhum model de grupo conhecido carregou nesta versao." + CRLF
    Else
        cTxt += "Model de grupo em uso: " + cGrpMdl + CRLF
    EndIf

    ConOut("CIPSEC01-DIAG: " + CRLF + cTxt)
Return cTxt

//-------------------------------------------------------------------
// Disseca um model MVC carregado: lista sub-models e campos de cada um,
// tentando varios encadeamentos de metodo (defensivo - nada derruba o
// servidor). O objetivo e descobrir os IDs de sub-model e os nomes de
// campo REAIS desta versao (grupo e acesso por rotina).
//-------------------------------------------------------------------
Static Function CipMdlDmp(oMdl)
    Local cT    := ""
    Local aSub  := {}
    Local aIds  := Nil
    Local nI    := 0
    Local oSub  := Nil
    Local aF    := Nil

    // Lista TODOS os sub-models de verdade (revela o grid de acesso).
    Begin Sequence
        aIds := oMdl:GetModelsId()
    Recover
        aIds := Nil
    End Sequence
    If ValType(aIds) == "A"
        cT += "  GetModelsId -> " + cValToChar(Len(aIds)) + " sub-models:" + CRLF
        For nI := 1 To Len(aIds)
            If ValType(aIds[nI]) == "A"
                AAdd(aSub, cValToChar(aIds[nI][1]))
            Else
                AAdd(aSub, cValToChar(aIds[nI]))
            EndIf
        Next nI
    Else
        cT += "  GetModelsId nao disponivel - usando lista conhecida" + CRLF
        aSub := {"DATAGROUP"}
    EndIf

    // dump dos campos de cada sub-model
    For nI := 1 To Len(aSub)
        oSub := Nil
        Begin Sequence
            oSub := oMdl:GetModel(aSub[nI])
        Recover
            oSub := Nil
        End Sequence
        If oSub == Nil
            cT += "  submodel [" + aSub[nI] + "]: (nao resolve GetModel)" + CRLF
            Loop
        EndIf
        cT += "  submodel [" + aSub[nI] + "] tipo=" + CipTpMdl(oSub) + CRLF
        aF := Nil
        Begin Sequence
            aF := oSub:GetStruct():GetFields()
        Recover
            aF := Nil
        End Sequence
        If ValType(aF) == "A"
            cT += "    campos (" + cValToChar(Len(aF)) + "):" + CRLF
            cT += CipFlds(aF)
        Else
            cT += "    (sem GetStruct:GetFields)" + CRLF
        EndIf
    Next nI
Return cT

//-------------------------------------------------------------------
// Descobre se um sub-model e form (header) ou grid (detalhe/linhas).
//-------------------------------------------------------------------
Static Function CipTpMdl(oSub)
    Local cTp := "?"
    Begin Sequence
        If oSub:ClassName() == "FWFORMGRID"
            cTp := "GRID(linhas)"
        ElseIf oSub:ClassName() == "FWFORMFIELD"
            cTp := "FORM(header)"
        Else
            cTp := oSub:ClassName()
        EndIf
    Recover
        cTp := "?"
    End Sequence
Return cTp

//-------------------------------------------------------------------
// Imprime as primeiras linhas de uma lista de campos de struct MVC.
// Nao sei a posicao exata do nome nesta versao, entao mostro varias
// posicoes de cada linha pra identificar o layout real.
//-------------------------------------------------------------------
Static Function CipFlds(aF)
    Local c  := ""
    Local n  := 0
    For n := 1 To Len(aF)
        c += "      " + CipRow(aF[n]) + CRLF
        If n >= 25
            c += "      ..." + CRLF
            Exit
        EndIf
    Next n
Return c

//-------------------------------------------------------------------
// Renderiza uma linha (array) de struct de forma segura (posicoes 1..6).
//-------------------------------------------------------------------
Static Function CipRow(aRow)
    Local c := ""
    Local n := 0
    Local nM := 20
    If ValType(aRow) != "A"
        Return cValToChar(aRow)
    EndIf
    If Len(aRow) < nM
        nM := Len(aRow)
    EndIf
    For n := 1 To nM
        If ValType(aRow[n]) $ "CNLD"
            c += "|" + cValToChar(aRow[n])
        Else
            c += "|" + ValType(aRow[n])
        EndIf
    Next n
Return c

//-------------------------------------------------------------------
// GRUPOS: cria/atualiza os grupos via MVC (mesmo padrao do FWUSERACCOUNTDATA).
// So grava se lConfirma=.T.; senao apenas simula e lista o que faria.
//-------------------------------------------------------------------
Static Function CipGrup(aDados, lConfirma)
    Local cTxt    := ""
    Local cGrpMdl := ""
    Local nI      := 0
    Local nOk     := 0
    Local nFalha  := 0
    Local cErr    := ""

    CipDiag(@cGrpMdl)
    If Empty(cGrpMdl)
        Return "Nao achei o model de grupo nesta versao - rode DIAG e avise a equipe. Nada gravado."
    EndIf

    If !lConfirma
        cTxt := "SIMULACAO (lConfirma=.F.). Criaria " + cValToChar(Len(aDados)) + " grupos:" + CRLF
        For nI := 1 To Len(aDados)
            cTxt += "  " + aDados[nI][1] + CRLF
            If nI >= 40
                cTxt += "  ..." + CRLF
                Exit
            EndIf
        Next nI
        cTxt += "Para gravar de verdade: U_CIPSEC01('GRUPOS', <csv>, .T.)"
        Return cTxt
    EndIf

    For nI := 1 To Len(aDados)
        cErr := ""
        If CipNewG(cGrpMdl, aDados[nI][1], aDados[nI][1], @cErr)
            nOk++
        Else
            nFalha++
            cTxt += "  FALHA " + aDados[nI][1] + ": " + cErr + CRLF
        EndIf
    Next nI
    cTxt := "Grupos gravados OK: " + cValToChar(nOk) + " | falhas: " + cValToChar(nFalha) + CRLF + cTxt
Return cTxt

//-------------------------------------------------------------------
// Cria/atualiza UM grupo pelo model MVC descoberto. Tenta inclusao;
// se ja existir, tenta alteracao. Campos padrao: GRP_COD / GRP_DESC.
//-------------------------------------------------------------------
Static Function CipNewG(cGrpMdl, cCod, cDesc, cErr)
    Local oMdl := Nil
    Local lRet := .F.
    Local aErro
    Local oErr
    Local bBlk
    Local nK := 0
    Local lS1 := .F.
    Local lS2 := .F.
    Local xChk
    // Ambiente transacional que o contexto headless pode nao ter.
    Private __TTSINUSE := 0
    Private __TTSKEEP  := .F.
    Private __TTSPUSH  := {}
    Private __TTSBREAK := {}
    Private __CLOGSIGA := ""

    Default cErr := ""
    cErr := ""

    bBlk := ErrorBlock({|e| Break(e)})  // captura erro de runtime no Begin Sequence
    Begin Sequence
        oMdl := FWLoadModel(cGrpMdl)
        oMdl:SetOperation(3)   // 3 = inclusao
        oMdl:Activate()
        // Estrutura REAL descoberta no DIAG: model FWGROUPACCOUNTDATA,
        // submodel DATAGROUP, codigo=GR__CODIGO (C28), nome=GR__NOME (C30).
        xChk := oMdl:SetValue("DATAGROUP", "GR__ID", Left(cCod, 6))  // tenta a chave 6 chars
        lS1  := oMdl:SetValue("DATAGROUP", "GR__CODIGO", cCod)
        If !lS1
            aErro := oMdl:GetErrorMessage()
            If ValType(aErro) == "A" .And. Len(aErro) >= 6
                cErr := "SetValue GR__CODIGO rejeitou[GR__ID set=" + cValToChar(xChk) + "]: [" + cValToChar(aErro[5]) + "] " + cValToChar(aErro[6])
            EndIf
        EndIf
        lS2 := oMdl:SetValue("DATAGROUP", "GR__NOME", cDesc)
        xChk := oMdl:GetValue("DATAGROUP", "GR__CODIGO")
        If oMdl:VldData()
            oMdl:CommitData()
            lRet := .T.
        Else
            aErro := oMdl:GetErrorMessage()
            cErr += " | set1=" + cValToChar(lS1) + " set2=" + cValToChar(lS2) + ;
                    " lidoGR__CODIGO=[" + AllTrim(cValToChar(xChk)) + "] VldData=F"
            If ValType(aErro) == "A" .And. Len(aErro) >= 6
                cErr += " msg6=" + cValToChar(aErro[6])
            EndIf
        EndIf
        Begin Sequence ; oMdl:DeActivate() ; Recover ; End Sequence
        Begin Sequence ; oMdl:Destroy()    ; Recover ; End Sequence
    Recover Using oErr
        lRet := .F.
        If ValType(oErr) == "O"
            cErr := "excecao: " + cValToChar(oErr:Description)
        Else
            cErr := "excecao ao gravar grupo"
        EndIf
    End Sequence
    ErrorBlock(bBlk)
Return lRet

//-------------------------------------------------------------------
// ACESSO: gravacao do acesso por rotina. SO roda apos o DIAG confirmar
// a estrutura e com lConfirma=.T. Enquanto a estrutura nao estiver
// validada nesta versao, NAO grava as cegas (seguranca de cliente).
//-------------------------------------------------------------------
Static Function CipAcess(aDados, lConfirma)
    Local cTxt    := ""
    Local cGrpMdl := ""
    Local nI      := 0
    Local nTot    := 0

    CipDiag(@cGrpMdl)
    For nI := 1 To Len(aDados)
        nTot += Len(aDados[nI][2])
    Next nI

    cTxt := "Acessos a aplicar: " + cValToChar(nTot) + " (grupo x rotina)." + CRLF
    cTxt += "A gravacao do acesso por rotina depende da estrutura confirmada" + CRLF
    cTxt += "pelo DIAG nesta versao. Rode U_CIPSEC01('DIAG') e envie o" + CRLF
    cTxt += "resultado para a equipe liberar esta etapa com seguranca." + CRLF
    cTxt += "(lConfirma=" + cValToChar(lConfirma) + ")"
Return cTxt

//-------------------------------------------------------------------
// Mostra texto na tela (se houver interface) e sempre no console.
//-------------------------------------------------------------------
Static Function CipShow(cTit, cTxt)
    ConOut("=== " + cTit + " ===")
    ConOut(cTxt)
    If IsBlind()
        Return
    EndIf
    MsgInfo(cTxt, cTit)
Return
