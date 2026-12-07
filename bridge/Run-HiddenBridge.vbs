Option Explicit

Dim shell, command, index

If WScript.Arguments.Count = 0 Then WScript.Quit 87
Set shell = CreateObject("WScript.Shell")
command = QuoteArg(WScript.Arguments(0))
For index = 1 To WScript.Arguments.Count - 1
  command = command & " " & QuoteArg(WScript.Arguments(index))
Next
WScript.Quit shell.Run(command, 0, True)

Function QuoteArg(value)
  Dim result, slashes, i, c
  result = Chr(34)
  slashes = 0
  For i = 1 To Len(value)
    c = Mid(value, i, 1)
    If c = "\" Then
      slashes = slashes + 1
    ElseIf c = Chr(34) Then
      result = result & String(slashes * 2 + 1, "\") & c
      slashes = 0
    Else
      result = result & String(slashes, "\") & c
      slashes = 0
    End If
  Next
  QuoteArg = result & String(slashes * 2, "\") & Chr(34)
End Function
