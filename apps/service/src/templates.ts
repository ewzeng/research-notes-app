export const DEFAULT_PREAMBLE = String.raw`% Shared project preamble.
\usepackage[T1]{fontenc}
\usepackage{amsmath,amsthm,mathtools}
\usepackage{newpxtext}
\usepackage{newpxmath}
\usepackage{graphicx}
\usepackage{float}
\usepackage{xcolor}
\usepackage{hyperref}
\usepackage{parskip} % paragraph spacing and list spacing for note-style prose
\newtheorem{theorem}{Theorem}[section]
\newtheorem{lemma}[theorem]{Lemma}
\newtheorem{proposition}[theorem]{Proposition}
\theoremstyle{definition}
\newtheorem{definition}[theorem]{Definition}

% Macros for Greek Letters
\renewcommand{\a}{\alpha}
\renewcommand{\b}{\beta}
\renewcommand{\d}{\delta}
\newcommand{\D}{\Delta}
\newcommand{\e}{\varepsilon}
\newcommand{\g}{\gamma}
\newcommand{\G}{\Gamma}
\renewcommand{\l}{\lambda}
\renewcommand{\L}{\Lambda}
\newcommand{\s}{\sigma}
\renewcommand{\th}{\theta}
\renewcommand{\o}{\omega}
\renewcommand{\O}{\Omega}
\renewcommand{\t}{\tau}
\newcommand{\var}{\varphi}
\newcommand{\z}{\zeta}

% Macros for math cal letters
\newcommand{\cA}{{\mathcal A}}
\newcommand{\cB}{{\mathcal B}}
\newcommand{\cC}{{\mathcal C}}
\newcommand{\cD}{{\mathcal D}}
\newcommand{\cE}{{\mathcal E}}
\newcommand{\cF}{{\mathcal F}}
\newcommand{\cH}{{\mathcal H}}
\newcommand{\cI}{{\mathcal I}}
\newcommand{\cK}{{\mathcal K}}
\newcommand{\cL}{{\mathcal L}}
\newcommand{\cM}{{\mathcal M}}
\newcommand{\cN}{{\mathcal N}}
\newcommand{\cO}{{\mathcal O}}
\newcommand{\cP}{{\mathcal P}}
\newcommand{\cS}{{\mathcal S}}
\newcommand{\cT}{{\mathcal T}}
\newcommand{\cU}{{\mathcal U}}
\newcommand{\cV}{{\mathcal V}}
\newcommand{\cW}{{\mathcal W}}
\newcommand{\cY}{{\mathcal Y}}

% Macros for blackboard bold letters
\newcommand{\bZ}{{\mathbb Z}}
\newcommand{\bP}{{\mathbb P}}
\newcommand{\bE}{{\mathbb E}}
\newcommand{\bR}{{\mathbb R}}
\newcommand{\bC}{{\mathbb C}}
\newcommand{\bT}{{\mathbb T}}
\newcommand{\bN}{{\mathbb N}}
\newcommand{\bQ}{{\mathbb Q}}
\newcommand{\bF}{{\mathbb F}}
\newcommand{\bS}{{\mathbb S}}

% Other macros
\newcommand{\sepline}{%
  \par\noindent\rule{\linewidth}{1pt}\par%
}
\renewcommand{\i}{\infty}
\DeclareMathOperator{\ran}{ran}
\DeclareMathOperator{\spann}{span}
\DeclareMathOperator{\supp}{supp}
\DeclareMathOperator{\dist}{dist}
\DeclareMathOperator{\Var}{Var}
\DeclareMathOperator{\Sparse}{Sparse}
\DeclareMathOperator{\Ball}{Ball}
\DeclareMathOperator{\vol}{vol}
\DeclareMathOperator{\Tr}{tr}
\DeclareMathOperator{\partition}{part}

% Sans serif E
\newcommand{\ssE}{{\text{\sffamily E}}}

% Unitalized d for integrals
\newcommand*\diff{\mathop{}\!\mathrm{d}}
\newcommand*\Diff[1]{\mathop{}\!\mathrm{d^#1}}
`;

export const RESEARCH_NOTES_INCORRECT_STYLE = String.raw`% Research Notes incorrect-section markup v4
\RequirePackage[most]{tcolorbox}
\newtcolorbox{researchincorrect}{
  enhanced,
  breakable,
  parbox=false,
  colback=red!1,
  colframe=red!62!black,
  boxrule=0.55pt,
  arc=1.4mm,
  left=7pt,
  right=7pt,
  top=5pt,
  bottom=5pt,
  before skip=8pt,
  after skip=2pt,
  oversize,
}
\NewDocumentCommand{\researchincorrectcomment}{m}{%
  \par\smallskip\noindent\hfill
  \begin{minipage}{0.96\linewidth}
    \footnotesize\color{red!52!black}\textbf{Comment.}\enspace #1
  \end{minipage}\par\smallskip
}
`;

export const RESEARCH_NOTES_STYLE = String.raw`\NeedsTeXFormat{LaTeX2e}
\ProvidesPackage{researchnotes}[2026/12/16 Research notes helpers]
\RequirePackage{xcolor}
\RequirePackage{xparse}
\RequirePackage{hyperref}
\ExplSyntaxOn
\keys_define:nn { researchnotes/issue }
  {
    id .tl_set:N = \l_rn_issue_id_tl,
    target .tl_set:N = \l_rn_issue_target_tl,
    kind .choice:,
    kind / needs-checking .code:n = { \tl_set:Nn \l_rn_issue_kind_tl { Needs~checking } \colorlet{rnissue}{orange!70!black} },
    kind / gap .code:n = { \tl_set:Nn \l_rn_issue_kind_tl { Gap~identified } \colorlet{rnissue}{red!75!black} },
    kind / false-statement .code:n = { \tl_set:Nn \l_rn_issue_kind_tl { False~statement } \colorlet{rnissue}{red!90!black} },
    found .tl_set:N = \l_rn_issue_found_tl,
    state .choice:,
    state / open .code:n = { \bool_set_true:N \l_rn_issue_open_bool },
    state / resolved .code:n = { \bool_set_false:N \l_rn_issue_open_bool },
    resolution .tl_set:N = \l_rn_issue_resolution_tl,
    resolution .initial:n = {}
  }
\NewDocumentCommand{\researchanchor}{m}{\hypertarget{rn-anchor-#1}{}}
\NewDocumentCommand{\researchissue}{O{}m}
  {
    \group_begin:
    \bool_set_true:N \l_rn_issue_open_bool
    \tl_clear:N \l_rn_issue_resolution_tl
    \keys_set:nn { researchnotes/issue } {#1}
    \par\smallskip
    \noindent\begingroup\color{rnissue}
    \textbf{\tl_use:N \l_rn_issue_kind_tl\space---\space\tl_use:N \l_rn_issue_found_tl.}\quad #2
    \bool_if:NF \l_rn_issue_open_bool
      {\quad\textit{Resolved: \tl_use:N \l_rn_issue_resolution_tl}}
    \endgroup\par\smallskip
    \group_end:
  }
\NewDocumentCommand{\notelink}{m m m}
  {\href{researchnote://#1/#2}{#3}}
\ExplSyntaxOff
\renewcommand{\maketitle}{}
${RESEARCH_NOTES_INCORRECT_STYLE}
`;

export function noteTex(overview = false): string {
  const body = overview
    ? String.raw`\section*{Objective}

\section*{Established results}

\section*{Current obstruction}

\section*{Next step}

\section*{Where I left off}
`
    : "% Write the note here.\n";
  return String.raw`\documentclass[11pt]{article}
\input{../../preamble.tex}
\input{../../researchnotes.sty}
\begin{document}

${body}
\end{document}
`;
}

export const PROJECT_README = String.raw`# Standalone compilation

Each note is an ordinary LaTeX root. From a note directory run:

    latexmk -pdf -synctex=1 -interaction=nonstopmode main.tex

The note includes the project preamble and helper package by relative path. Keep the
whole project directory (including figures) when copying source material.
`;

